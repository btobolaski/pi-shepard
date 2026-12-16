import { setTimeout } from "node:timers/promises";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { Server } from "node:net";
import type { TestContext } from "node:test";

import {
  createEventBus,
  DefaultResourceLoader,
  SettingsManager,
  type ExtensionAPI,
  type ExtensionContext,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";

import type { Binding } from "../src/bridge.ts";
import type { NativeAdapter } from "../src/herdr.ts";
import type { DelegationService, PermissionProvider } from "../src/permissions.ts";

export function testEnv(t: TestContext, key: string, value?: string) {
  const previous = process.env[key];
  const set = (v?: string) => {
    if (v === undefined) delete process.env[key];
    else process.env[key] = v;
  };
  set(value);
  t.after(() => set(previous));
}

export async function mockPiPath(t: TestContext, prepend: string[] = []) {
  const directory = await tempDir(t);
  const pi = join(directory, "pi");
  await writeFile(pi, "", { mode: 0o700 });
  testEnv(t, "PATH", [...prepend, directory].join(delimiter));
  return pi;
}
export function busyError(overrides: Record<string, unknown> = {}) {
  return Object.assign(new Error("native busy: shell still initializing"), {
    code: 1,
    killed: false,
    signal: null,
    stderr: JSON.stringify({ error: { code: "agent_pane_busy" } }),
    ...overrides,
  });
}

export function deferred(t: TestContext) {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  t.after(() => release());
  return { gate, release };
}

export function failOnceClose(t: TestContext, message: string) {
  const close = Server.prototype.close;
  let fail = true;
  t.mock.method(Server.prototype, "close", function (this: Server, ...args: Parameters<Server["close"]>) {
    if (fail) {
      fail = false;
      throw new Error(message);
    }
    return close.apply(this, args);
  });
}
export function holdStartupReturn(t: TestContext, panes: NativeAdapter, gate: Promise<void>) {
  const open = panes.open;
  t.mock.method(panes, "open", async (...args: Parameters<NativeAdapter["open"]>) => {
    await open(...args);
    await gate;
  });
}

export function captureServer(t: TestContext): () => Server {
  let server: Server | undefined;
  const listen = Server.prototype.listen;
  t.mock.method(Server.prototype, "listen", function (this: Server, ...args: unknown[]) {
    server = this;
    return Reflect.apply(listen, this, args);
  });
  return () => {
    if (!server) throw new Error("Expected socket server to listen");
    return server;
  };
}

export const shepardEntry = fileURLToPath(new URL("../src/index.ts", import.meta.url));
export const agent = {
  name: "test",
  description: "test",
  model: "p/m",
  tools: ["read"],
  disabledExtensions: [] as string[],
  instructions: "instructions",
};
export const binding = {
  endpoint: "/unused/socket",
  parentSessionId: "parent",
  taskId: "child-task",
  sessionId: "child",
  agentName: "test",
  model: "p/m",
};
export async function tempDir(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), "shp-test-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  return home;
}
export async function resources(
  home: string,
  options?: Partial<ConstructorParameters<typeof DefaultResourceLoader>[0]>,
) {
  const loader = new DefaultResourceLoader({
    cwd: home,
    agentDir: home,
    settingsManager: SettingsManager.inMemory({}),
    noExtensions: true,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
    ...options,
  });
  await loader.reload();
  return loader;
}
export function fakePi(binding: Binding) {
  const handlers = new Map<string, ((event: unknown, ctx: ExtensionContext) => unknown)[]>();
  const tools = new Map<string, ToolDefinition>();
  const messages: string[] = [];
  const diagnostics: string[] = [];
  const notifications: { message: unknown; options: unknown }[] = [];
  let idle = true;
  let abortRequests = 0;
  let shutdownRequests = 0;
  let shutdown: Promise<unknown> | undefined;
  const startShutdown = () => (shutdown ??= Promise.resolve().then(() => emit("session_shutdown", { reason: "quit" })));
  let loadout = ["read", "shepard_progress", "shepard_ask", "shepard_complete"];
  const ctx = {
    mode: "tui",
    cwd: process.cwd(),
    model: {
      provider: binding.model.split("/")[0],
      id: binding.model.slice(binding.model.indexOf("/") + 1),
    },
    sessionManager: {
      getSessionId: () => binding.sessionId,
      getSessionFile: () => "/native/child.jsonl",
    },
    modelRegistry: { hasConfiguredAuth: () => true },
    isIdle: () => idle,
    signal: undefined,
    abort: () => {
      abortRequests++;
    },
    shutdown: () => {
      shutdownRequests++;
      if (idle) void startShutdown();
    },
    ui: { notify: (message: string) => diagnostics.push(message) },
  } as unknown as ExtensionContext;
  async function emit(name: string, event: unknown = {}) {
    if (name === "agent_start") {
      idle = false;
      ctx.signal = new AbortController().signal;
    } else if (name === "agent_settled") {
      idle = true;
      ctx.signal = undefined;
    }
    const results: unknown[] = [];
    for (const handler of handlers.get(name) ?? []) results.push(await handler(event, ctx));
    if (name === "agent_end") ctx.signal = undefined;
    if (name === "agent_settled" && shutdownRequests) void startShutdown();
    return results;
  }
  const pi = {
    events: createEventBus(),
    on: (name: string, handler: (event: unknown, ctx: ExtensionContext) => unknown) => {
      const list = handlers.get(name) ?? [];
      list.push(handler);
      handlers.set(name, list);
      return () => {};
    },
    registerTool: (tool: ToolDefinition) => tools.set(tool.name, tool),
    getActiveTools: () => loadout,
    setActiveTools: (names: string[]) => {
      loadout = names;
    },
    // Native API handoff does not synchronously acknowledge acceptance or execution.
    sendUserMessage: (message: string) => {
      messages.push(message);
    },
    sendMessage: (message: unknown, options: unknown) => notifications.push({ message, options }),
  } as unknown as ExtensionAPI;
  async function tool(name: string, input: unknown, signal?: AbortSignal) {
    const tool = tools.get(name);
    if (!tool) throw new Error("Missing tool " + name);
    return tool.execute("call", input, signal, undefined, ctx as Parameters<typeof tool.execute>[4]);
  }
  return {
    pi,
    ctx,
    tools,
    messages,
    diagnostics,
    notifications,
    emit,
    tool,
    loadout: () => loadout,
    abortRequests: () => abortRequests,
    shutdownRequests: () => shutdownRequests,
    shutdownFinished: () => shutdown,
    idle: () => emit("agent_settled"),
  };
}
export function fakePermissions(binding: Binding) {
  let listener: ((pending: readonly unknown[]) => void) | undefined;
  const identities: unknown[] = [];
  const service: DelegationService = {
    connectDelegation: async (identity) => {
      identities.push(identity);
      return {
        capability: "interactive-delegation-v1",
        parentSessionId: binding.parentSessionId,
        childSessionId: binding.sessionId,
      };
    },
    subscribeDelegatedWaits: (callback) => {
      listener = callback;
      callback([]);
      return () => {
        listener = undefined;
      };
    },
  };
  const provider: PermissionProvider = {
    getPermissionsService: (sessionId) => {
      if (sessionId !== binding.sessionId) throw new Error("Expected exact child service lookup");
      return service;
    },
  };
  return {
    provider,
    service,
    identities,
    wait: (active: boolean) => listener?.(active ? [{}] : []),
  };
}
export async function until(predicate: () => boolean | Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 3000;
  while (!(await predicate())) {
    if (Date.now() > deadline) throw new Error("Test observation timed out");
    await setTimeout(5);
  }
}
