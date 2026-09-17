import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test, type TestContext } from "node:test";
import {
  createAgentSession,
  DefaultResourceLoader,
  SessionManager,
  SettingsManager,
  type ExtensionAPI,
  type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import child, { type DelegationService } from "../src/child.ts";
import shepard, { childArgs } from "../src/index.ts";
import {
  agentAssignment,
  complete,
  letters,
  mailbox,
  optionalJSON,
  post,
  privateDir,
  readConfig,
  readJSON,
  summary,
  validateMessage,
  workflowAssignment,
  writeJSON,
  type Assignment,
  type Config,
  type Message,
} from "../src/core.ts";
import { herdrEnvironment, launchPane, rpc } from "../src/herdr.ts";

type Tool = Parameters<ExtensionAPI["registerTool"]>[0];
type Command = Parameters<ExtensionAPI["registerCommand"]>[1];

async function until(condition: () => boolean): Promise<void> {
  const deadline = performance.now() + 5000;
  while (!condition()) {
    assert.ok(performance.now() < deadline, "Timed out waiting for the observed condition");
    await delay(20);
  }
}

function withEnv(t: TestContext, values: Record<string, string>): void {
  const saved = Object.keys(values).map((key) => [key, process.env[key]] as const);
  Object.assign(process.env, values);
  t.after(() => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

type RpcRequest = { id: string; method: string; params: Record<string, unknown> };
async function fakeHerdr(
  t: TestContext,
  dir: string,
  handle?: (request: RpcRequest, socket: net.Socket) => void | false,
) {
  const path = join(dir, "herdr.sock");
  withEnv(t, { HERDR_ENV: "1", HERDR_SOCKET_PATH: path, HERDR_WORKSPACE_ID: "w-test" });
  const requests: RpcRequest[] = [];
  const server = net.createServer((socket) => {
    let buffer = "";
    socket.on("data", (data) => {
      buffer += data;
      if (!buffer.includes("\n")) return;
      const request: RpcRequest = JSON.parse(buffer.trim());
      requests.push(request);
      // A custom handler returns false to use the normal successful reply.
      if (handle && handle(request, socket) !== false) return;
      const result =
        request.method === "tab.create"
          ? { type: "tab_created", root_pane: { pane_id: "w-test:p1" }, tab: { tab_id: "w-test:t1" } }
          : { type: "agent_started", agent: { pane_id: "w-test:p1", terminal_id: "terminal" } };
      socket.end(JSON.stringify({ id: request.id, result }) + "\n");
    });
  });
  await new Promise<void>((resolve) => server.listen(path, resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return { path, requests };
}

function fixture(t: { after(fn: () => void): void }) {
  const dir = fs.mkdtempSync(join(tmpdir(), "shepard-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const config: Config = {
  permissionExtension: "permission.ts",
  agents: {
    reader: { instructions: "Read carefully", model: "provider/model", tools: ["read"], extensions: ["ext.ts"] },
  },
  workflows: {
    inspect: {
      agent: "reader",
      prompt: "Inspect only this path",
      input: {
        type: "object",
        additionalProperties: false,
        required: ["path"],
        properties: { path: { type: "string", enum: ["README.md"] } },
      },
      output: {
        type: "object",
        additionalProperties: false,
        required: ["ok"],
        properties: { ok: { type: "boolean" } },
      },
    },
  },
};

function harness(cwd: string, sessionId = "parent") {
  const hooks = new Map<string, Array<(event: unknown, ctx: ExtensionContext) => unknown>>();
  const tools = new Map<string, Tool>();
  const commands = new Map<string, Command>();
  const events = new EventEmitter();
  const messages: unknown[] = [];
  const entries: unknown[] = [];
  const notifications: string[] = [];
  const statuses: unknown[] = [];
  let active: string[] = [];
  const ctx = {
    cwd,
    mode: "tui",
    hasUI: true,
    model: { provider: "provider", id: "model" },
    isIdle: () => true,
    isProjectTrusted: () => true,
    sessionManager: {
      getSessionId: () => sessionId,
      getSessionFile: () => join(cwd, "session.jsonl"),
      getEntries: () => entries,
    },
    ui: {
      notify: (text: string) => notifications.push(text),
      setStatus: (_key: string, text: unknown) => statuses.push(text),
      select: async (_title: string, values: string[]) => values[0],
      confirm: async () => false,
    },
  } as unknown as ExtensionContext;
  const pi = {
    on: (name: string, handler: (event: unknown, ctx: ExtensionContext) => unknown) =>
      hooks.set(name, [...(hooks.get(name) ?? []), handler]),
    registerTool: (tool: Tool) => tools.set(tool.name, tool),
    registerCommand: (name: string, command: Command) => commands.set(name, command),
    registerFlag: () => {},
    getFlag: (name: string) => join(cwd, name === "shepard-permission-service" ? "service.mjs" : "shepard.json"),
    getAllTools: () => [...tools.values(), { name: "read" }, { name: "bash" }],
    setActiveTools: (names: string[]) => {
      active = names;
    },
    getActiveTools: () => active,
    sendMessage: (message: unknown) => messages.push(message),
    sendUserMessage: (content: unknown, options: unknown) => messages.push({ content, options }),
    appendEntry: (customType: string, data: unknown) => entries.push({ type: "custom", customType, data }),
    events: {
      emit: (name: string, value: unknown) => {
        events.emit(name, value);
      },
      on: (name: string, listener: (...args: any[]) => void) => {
        events.on(name, listener);
        return () => {
          events.off(name, listener);
        };
      },
    },
  } as unknown as ExtensionAPI;
  return {
    pi,
    ctx,
    tools,
    commands,
    events,
    messages,
    entries,
    notifications,
    statuses,
    emit: async (name: string, event: unknown = {}) =>
      Promise.all((hooks.get(name) ?? []).map((handler) => handler(event, ctx))),
    execute: (name: string, args: unknown, signal?: AbortSignal) => {
      const tool = tools.get(name);
      assert.ok(tool, `missing tool ${name}`);
      return tool.execute("call", args, signal, undefined, ctx);
    },
  };
}

function permissionProvider(t: { after(fn: () => void): void }, dir: string) {
  type Wait = Parameters<Parameters<DelegationService["subscribeDelegatedWaits"]>[0]>[0];
  const listeners = new Set<(pending: Wait) => void>();
  const calls: Array<Parameters<DelegationService["connectDelegation"]>[0]> = [];
  const service: DelegationService = {
    async connectDelegation(identity) {
      calls.push(identity);
      return {
        capability: "interactive-delegation-v1",
        delegationId: "binding",
        parentSessionId: identity.parentSessionId,
        childSessionId: identity.childSessionId,
      };
    },
    getDelegationState: () => ({ status: "ready", delegationId: "binding" }),
    subscribeDelegatedWaits(listener) {
      listeners.add(listener);
      listener([]);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  const provider = { current: service as DelegationService | undefined, lookups: [] as string[] };
  const key = Symbol.for(dir);
  const global = globalThis as Record<symbol, unknown>;
  global[key] = provider;
  t.after(() => {
    delete global[key];
  });
  const file = join(dir, "service.mjs");
  fs.writeFileSync(
    file,
    `export function getPermissionsService(id) {
    const provider = globalThis[Symbol.for(${JSON.stringify(dir)})];
    provider.lookups.push(id);
    return id && id !== "parent" ? provider.current : undefined;
  }`,
  );
  return {
    provider,
    service,
    calls,
    listeners,
    file,
    waits: (pending: Wait) => {
      for (const listener of listeners) listener(pending);
    },
  };
}

function setupChild(t: { after(fn: () => void | Promise<void>): void }, available = true) {
  const dir = fs.mkdtempSync(join(tmpdir(), "shepard-child-test-"));
  const assignment = agentAssignment(config, "reader", "Do the task", "parent", dir);
  writeJSON(join(dir, "assignment.json"), assignment);
  const h = harness(dir, "child");
  const permission = permissionProvider(t, dir);
  if (!available) permission.provider.current = undefined;
  child(h.pi, dir);
  t.after(async () => {
    await h.emit("session_shutdown");
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return {
    ...h,
    ...permission,
    dir,
    assignment,
    start: async () => {
      await h.emit("session_start");
      await until(() => h.pi.getActiveTools().length > 0 || h.notifications.length > 0);
    },
  };
}

async function setupParent(t: TestContext, dir = fixture(t), entries: unknown[] = []) {
  withEnv(t, { PI_CODING_AGENT_DIR: dir });
  for (const file of ["permission.ts", "ext.ts"])
    fs.writeFileSync(join(dir, file), "// Test placeholder; never launched");
  writeJSON(join(dir, "shepard.json"), config);
  const h = harness(dir);
  h.entries.push(...entries);
  shepard(h.pi);
  await h.emit("session_start");
  t.after(async () => {
    await h.emit("session_shutdown");
  });
  const root = join(dir, "shepard", "parent");
  return {
    ...h,
    dir,
    root,
    run: (overrides: Partial<Assignment> = {}) => {
      const assignment = agentAssignment(config, "reader", "task", "parent", dir);
      const run = join(root, assignment.id);
      fs.mkdirSync(run, { mode: 0o700 });
      writeJSON(join(run, "assignment.json"), { ...assignment, ...overrides });
      return { run, assignment };
    },
  };
}

test("mailbox ordering survives equal timestamps and clock rollback", (t) => {
  const dir = fixture(t);
  t.mock.method(Date, "now", () => 1000);
  post(dir, "to-child", { kind: "guidance", text: "first" });
  post(dir, "to-child", { kind: "guidance", text: "second" });
  t.mock.method(Date, "now", () => 1);
  post(dir, "to-child", { kind: "guidance", text: "third" });
  assert.deepEqual(
    letters<Message>(dir, "to-child").map(({ value }) => value.text),
    ["first", "second", "third"],
  );
});

test("mailbox sequence exhaustion cannot publish an unordered letter", (t) => {
  const dir = fixture(t);
  t.mock.method(Date, "now", () => Number.MAX_SAFE_INTEGER + 1);
  assert.throws(() => post(dir, "to-parent", { kind: "progress", text: "no" }), /sequence exhausted/);
  assert.equal(letters(dir, "to-parent").length, 0);
});

test("configuration and shipped example load without changing their contracts", (t) => {
  const file = join(fixture(t), "config.json");
  writeJSON(file, config);
  assert.deepEqual(readConfig(file), config);
  assert.doesNotThrow(() => readConfig("shepard.example.json"));
});

for (const [label, mutate, error] of [
  [
    "unbounded workflow input",
    (c: Config) => {
      c.workflows.inspect.input = { type: "object" };
    },
    /additionalProperties/,
  ],
  [
    "undeclared agent property",
    (c: Config) => Object.assign(c.agents.reader, { permission: "allow" }),
    /additional properties/,
  ],
  [
    "unknown schema keyword",
    (c: Config) => {
      c.workflows.inspect.output = { type: "string", unknownConstraint: true };
    },
    /unknown keyword/,
  ],
] as const) {
  test(`configuration rejects ${label}`, (t) => {
    const file = join(fixture(t), "config.json");
    const value = structuredClone(config);
    mutate(value);
    writeJSON(file, value);
    assert.throws(() => readConfig(file), error);
  });
}

test("workflow contracts reject overrides and only complete once with valid output", (t) => {
  const dir = fixture(t);
  assert.throws(() => workflowAssignment(config, "inspect", { path: "README.md", model: "evil" }, "parent", dir));
  assert.throws(() => workflowAssignment(config, "inspect", { path: "secrets" }, "parent", dir));
  assert.throws(() => agentAssignment(config, "toString", "task", "parent", dir));
  const assignment = workflowAssignment(config, "inspect", { path: "README.md" }, "parent", dir);
  assert.equal(assignment.agent.model, config.agents.reader.model);
  assert.match(assignment.task, /Inspect only this path/);
  assert.throws(() => complete(dir, assignment, { ok: "true" }));
  complete(dir, assignment, { ok: true });
  assert.throws(() => complete(dir, assignment, { ok: false }), /already completed/);
  assert.deepEqual(readJSON<{ result: unknown }>(join(dir, "result.json")).result, { ok: true });
});

test("mailboxes reject path traversal, oversized JSON and permission-shaped messages", (t) => {
  const dir = fixture(t);
  assert.throws(() => mailbox(dir, "../escape"), /identifier/);
  assert.throws(() => post(dir, "to-parent", { text: "x".repeat(128 * 1024) }), /oversized/);
  assert.equal(letters(dir, "to-parent").length, 0);
  post(dir, "to-parent", { kind: "progress", text: "Ready" });
  const { value } = letters<Message>(dir, "to-parent")[0];
  validateMessage(value);
  assert.throws(() => validateMessage({ ...value, kind: "approve" } as unknown as Message));
  assert.throws(() => validateMessage({ ...value, allow: true } as Message));
  const record = join(dir, "to-parent", `${value.id}.json`);
  writeJSON(record, { ...value, id: "mismatch" });
  assert.throws(() => letters(dir, "to-parent"), /ID does not match/);
  fs.writeFileSync(record, "{");
  assert.deepEqual(letters(dir, "to-parent", { skip: (id) => id === value.id }), []);
});

test("JSON records must be bounded regular files", (t) => {
  const dir = fixture(t);
  const file = join(dir, "large.json");
  fs.writeFileSync(file, " ".repeat(128 * 1024 + 1));
  assert.throws(() => readJSON(file), /bounded regular file/);
  assert.throws(() => readJSON(dir), /bounded regular file/);
});

test("private directories reject shared access and non-directory paths", (t) => {
  const dir = fixture(t);
  fs.chmodSync(dir, 0o777);
  assert.throws(() => privateDir(dir), /owned private directory/);
  const file = join(dir, "file");
  fs.writeFileSync(file, "");
  assert.throws(() => privateDir(file));
});

test("private directories reject foreign ownership", { skip: !process.getuid }, (t) => {
  const dir = fixture(t);
  const owner = fs.statSync(dir).uid;
  t.mock.method(process as { getuid(): number }, "getuid", () => owner + 1);
  assert.throws(() => privateDir(dir), /owned private directory/);
});

test("missing permission service fails closed even with an interactive TUI", async (t) => {
  const h = setupChild(t, false);
  let clock = Date.now();
  t.mock.method(Date, "now", () => clock);
  await h.emit("session_start");
  writeJSON(join(h.dir, "start.json"), { start: true });
  clock += 10001;
  await until(() => h.notifications.length > 0);
  assert.deepEqual(h.pi.getActiveTools(), []);
  assert.match(readJSON<{ error: string }>(join(h.dir, "child.json")).error, /Permission service unavailable/);
  assert.deepEqual(await h.emit("input"), [{ action: "handled" }]);
  assert.deepEqual(await h.emit("tool_call", { toolName: "read" }), [], "Shepard has no permission or allowlist gate");
  assert.equal(h.messages.length, 0);
  await assert.rejects(() => h.execute("shepard_complete", { result: "no" }));
});

test("late service publication and handshake gate activation and task delivery", async (t) => {
  const h = setupChild(t, false);
  let finish!: (value: Awaited<ReturnType<DelegationService["connectDelegation"]>>) => void;
  const connect = t.mock.method(
    h.service,
    "connectDelegation",
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await h.emit("session_start");
  await until(() => h.provider.lookups.length > 0);
  writeJSON(join(h.dir, "start.json"), { start: true });
  h.provider.current = h.service;
  h.events.emit("permissions:ready");
  h.events.emit("permissions:ready");
  await until(() => Boolean(finish));
  assert.equal(connect.mock.callCount(), 1);
  assert.deepEqual(h.pi.getActiveTools(), []);
  assert.deepEqual(h.messages, []);
  finish({
    capability: "interactive-delegation-v1",
    delegationId: "binding",
    parentSessionId: "parent",
    childSessionId: "child",
  });
  await until(() => h.messages.length === 1);
  assert.equal(h.pi.getActiveTools().length, 3);
});

for (const failure of ["unsupported", "rejected", "wrong identity"]) {
  test(`delegation ${failure} cannot activate a child`, async (t) => {
    const h = setupChild(t);
    if (failure === "unsupported") h.provider.current = {} as DelegationService;
    else
      t.mock.method(h.service, "connectDelegation", async () => {
        if (failure === "rejected") throw new Error("Parent unavailable");
        return {
          capability: "interactive-delegation-v1",
          delegationId: "binding",
          parentSessionId: "other",
          childSessionId: "child",
        };
      });
    await h.start();
    assert.deepEqual(h.pi.getActiveTools(), []);
    assert.equal(summary(h.dir).activity, "error");
    assert.equal(h.messages.length, 0);
  });
}

test("shutdown cancels connection and ignores late readiness", async (t) => {
  const h = setupChild(t);
  let finish!: (value: Awaited<ReturnType<DelegationService["connectDelegation"]>>) => void;
  let signal!: AbortSignal;
  t.mock.method(
    h.service,
    "connectDelegation",
    (_identity: Parameters<DelegationService["connectDelegation"]>[0], options: { signal: AbortSignal }) => {
      signal = options.signal;
      return new Promise((resolve) => {
        finish = resolve;
      });
    },
  );
  await h.emit("session_start");
  await until(() => Boolean(finish));
  await h.emit("session_shutdown");
  assert.equal(signal.aborted, true);
  finish({
    capability: "interactive-delegation-v1",
    delegationId: "binding",
    parentSessionId: "parent",
    childSessionId: "child",
  });
  await delay(0);
  assert.deepEqual(h.pi.getActiveTools(), []);
  assert.equal(h.listeners.size, 0);
  assert.equal(h.events.listenerCount("permissions:ready"), 0);
});

test("service replacement ignores stale connection results and clears wait subscriptions", async (t) => {
  const h = setupChild(t);
  let finish!: (value: Awaited<ReturnType<DelegationService["connectDelegation"]>>) => void;
  const replacement = { ...h.service };
  t.mock.method(
    h.service,
    "connectDelegation",
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await h.emit("session_start");
  await until(() => Boolean(finish));
  h.provider.current = replacement;
  h.events.emit("permissions:ready");
  await until(() => h.pi.getActiveTools().length === 3);
  finish({ capability: "wrong", delegationId: "old", parentSessionId: "other", childSessionId: "child" });
  await delay(0);
  assert.deepEqual(h.notifications, []);
  const blocked: { active: boolean }[] = [];
  h.events.on("herdr:blocked", (event) => blocked.push(event));
  h.waits([{ delegationId: "binding", childSessionId: "child", requestId: "request" }]);
  await h.emit("session_shutdown");
  assert.deepEqual(
    blocked.map((event) => event.active),
    [true, false],
  );
  assert.equal(h.listeners.size, 0);
});

test("binding loss disables the child and clears blocked activity", async (t) => {
  const h = setupChild(t);
  await h.start();
  h.waits([{ delegationId: "binding", childSessionId: "child", requestId: "request" }]);
  t.mock.method(h.service, "getDelegationState", () => ({ status: "unavailable" }));
  await until(() => h.notifications.length > 0);
  assert.equal(summary(h.dir).activity, "error");
  assert.deepEqual(h.pi.getActiveTools(), []);
  assert.equal(h.listeners.size, 0);
});

for (const [name, patch] of [
  ["non-array tools", { agent: { ...config.agents.reader, tools: "read" } }],
  ["non-string instructions", { agent: { ...config.agents.reader, instructions: 7 } }],
  ["non-object output schema", { output: [] }],
  ["invalid output schema", { output: { type: "not-a-schema-type" } }],
  ["non-string task", { task: 7 }],
] as const) {
  test(`replayed assignment rejects ${name}`, async (t) => {
    const h = setupChild(t);
    writeJSON(join(h.dir, "assignment.json"), { ...h.assignment, ...patch });
    await h.emit("session_start");
    assert.deepEqual(h.pi.getActiveTools(), []);
    assert.equal(readJSON<{ activity: string }>(join(h.dir, "child.json")).activity, "error");
    assert.match(h.notifications[0], /must|schema/);
  });
}

for (const delivered of [null, "not-an-array", ["../escape"], [7]]) {
  test(`replayed delivery state rejects ${JSON.stringify(delivered)}`, async (t) => {
    const h = setupChild(t);
    writeJSON(join(h.dir, "seen-child.json"), delivered);
    await h.emit("session_start");
    assert.deepEqual(h.pi.getActiveTools(), []);
    assert.equal(readJSON<{ activity: string }>(join(h.dir, "child.json")).activity, "error");
  });
}

test("only configured tools activate; idle and exit never complete tasks", async (t) => {
  const h = setupChild(t);
  await h.start();
  assert.deepEqual(h.pi.getActiveTools().sort(), ["read", "shepard_complete", "shepard_contact"]);
  assert.deepEqual(await h.emit("session_before_switch"), [{ cancel: true }]);
  assert.deepEqual(await h.emit("session_before_fork"), [{ cancel: true }]);
  const prompt = (await h.emit("before_agent_start", { systemPrompt: "Base" }))[0] as { systemPrompt: string };
  assert.ok(prompt.systemPrompt.startsWith("Base"));
  assert.ok(prompt.systemPrompt.includes(config.agents.reader.instructions));
  assert.deepEqual(await h.emit("tool_call", { toolName: "read" }), []);
  await h.emit("agent_settled");
  assert.equal(summary(h.dir).session, join(h.dir, "session.jsonl"));
  assert.equal((summary(h.dir) as { task: string }).task, "incomplete");
  await h.emit("session_shutdown");
  assert.equal((summary(h.dir) as { task: string }).task, "incomplete");
  writeJSON(join(h.dir, "child.json"), { activity: "working", at: Date.now() - 15001 });
  assert.equal(summary(h.dir).activity, "unknown");
});

test("kickoff, completion, follow-up guidance and later child messages keep the session open", async (t) => {
  const h = setupChild(t);
  await h.start();
  writeJSON(join(h.dir, "start.json"), { start: true });
  await until(() => h.messages.length >= 1);
  assert.equal(h.messages.length, 1);
  const response = await h.execute("shepard_complete", { result: "done" });
  assert.equal(response.terminate, true);
  assert.equal((summary(h.dir) as { task: string }).task, "complete");
  const guidance = post(h.dir, "to-child", {
    kind: "guidance",
    text: "/do-not-execute is just text, not a command",
  });
  await until(() => h.messages.length >= 2);
  assert.equal(h.messages.length, 2);
  fs.writeFileSync(join(h.dir, "to-child", `${guidance}.json`), "{");
  post(h.dir, "to-child", { kind: "guidance", text: "Still receiving" });
  await until(() => h.messages.length >= 3);
  assert.deepEqual(h.notifications, []);
  await h.execute("shepard_contact", { kind: "progress", message: "Follow-up after completion" });
  assert.equal(letters(h.dir, "to-parent").length, 1);
  assert.deepEqual(await h.emit("input"), [undefined]);
  await assert.rejects(() => h.execute("shepard_complete", { result: "again" }), /already completed/);
});

test("wrong-direction child letters fail closed", async (t) => {
  const h = setupChild(t);
  await h.start();
  post(h.dir, "to-child", { kind: "progress", text: "wrong direction" });
  await until(() => h.notifications.length > 0);
  assert.match(h.notifications[0], /Unexpected child mailbox message kind/);
  assert.deepEqual(h.pi.getActiveTools(), []);
});

test("blocking question replies remain separate from observed permission waits", async (t) => {
  const h = setupChild(t);
  const blocked: unknown[] = [];
  h.events.on("herdr:blocked", (event) => blocked.push(event));
  await h.start();
  assert.deepEqual(h.calls, [
    { parentSessionId: "parent", childSessionId: "child", agentName: "reader", childCwd: h.dir },
  ]);
  assert.ok(h.provider.lookups.every((id) => id === "child"));
  const wait = { delegationId: "binding", childSessionId: "child", requestId: "permission-1" };
  h.waits([wait]);
  h.waits([wait, { ...wait, requestId: "permission-2" }]);
  await h.emit("agent_settled");
  assert.equal(summary(h.dir).activity, "blocked");
  const question = h.execute("shepard_contact", { kind: "question", message: "Which file?" });
  const request = letters<Message>(h.dir, "to-parent")[0].value;
  writeJSON(join(mailbox(h.dir, "question-answers"), `${request.id}.json`), { text: "README.md" });
  assert.match(JSON.stringify(await question), /README.md/);
  assert.equal(summary(h.dir).activity, "blocked");
  h.waits([wait]);
  assert.equal(blocked.length, 1);
  h.waits([]);
  assert.equal(summary(h.dir).activity, "idle");
  assert.deepEqual(
    blocked,
    [true, false].map((active) => ({ active, label: "Waiting for parent permission decision" })),
  );
  assert.ok(!fs.readdirSync(h.dir).some((name) => name.startsWith("permission-")));
});

test("question deadline fails closed after ten minutes", async (t) => {
  const h = setupChild(t);
  await h.start();
  let clock = Date.now();
  t.mock.method(Date, "now", () => clock);
  const response = h.execute("shepard_contact", { kind: "question", message: "Which file?" });
  clock += 600001;
  await assert.rejects(() => response, /No reply received within ten minutes/);
});

for (const [override, error] of [
  [{ model: "provider/other" }, /model was not selected/],
  [{ tools: ["missing"] }, /unavailable/],
] as const) {
  test(`child fails closed when ${error.source}`, async (t) => {
    const h = setupChild(t);
    writeJSON(join(h.dir, "assignment.json"), { ...h.assignment, agent: { ...h.assignment.agent, ...override } });
    await h.start();
    assert.match(h.notifications[0], error);
    assert.deepEqual(h.pi.getActiveTools(), []);
  });
}

test("launch uses exact model, registry allowlist and explicit extensions without a prompt", (t) => {
  const dir = fixture(t);
  const assignment = agentAssignment(config, "reader", "@sensitive --model evil", "parent", dir);
  assert.deepEqual(childArgs(assignment, "/permission.ts", "/shepard.ts"), [
    "--no-extensions",
    "--no-skills",
    "--no-prompt-templates",
    "--no-context-files",
    "--no-approve",
    "--tools",
    "read,shepard_contact,shepard_complete",
    "--shepard-permission-service",
    "/service.ts",
    "--provider",
    "provider",
    "--model",
    "model",
    "-e",
    "/shepard.ts",
    "-e",
    "/permission.ts",
    "-e",
    "ext.ts",
  ]);
  assert.throws(() => herdrEnvironment({}), /inside a Herdr/);
});

test("native Pi registry excludes disallowed built-in and dynamically registered tools", async (t) => {
  const dir = fixture(t);
  const args = childArgs(agentAssignment(config, "reader", "test", "parent", dir), "/permission.ts");
  const settingsManager = SettingsManager.inMemory();
  const resourceLoader = new DefaultResourceLoader({
    cwd: dir,
    agentDir: dir,
    settingsManager,
    noExtensions: true,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    agentsFilesOverride: () => ({ agentsFiles: [] }),
    extensionFactories: [
      (pi) => {
        for (const name of ["shepard_contact", "shepard_complete", "forbidden_extension"])
          pi.registerTool({
            name,
            label: name,
            description: name,
            parameters: { type: "object", properties: {} } as never,
            execute: async () => ({ content: [], details: {} }),
          });
        pi.on("session_start", () => {
          pi.registerTool({
            name: "forbidden_late",
            label: "Late",
            description: "Late",
            parameters: { type: "object", properties: {} } as never,
            execute: async () => ({ content: [], details: {} }),
          });
          pi.setActiveTools([
            "read",
            "write",
            "bash",
            "forbidden_late",
            "forbidden_extension",
            "shepard_contact",
            "shepard_complete",
          ]);
        });
      },
    ],
  });
  await resourceLoader.reload();
  const { session } = await createAgentSession({
    cwd: dir,
    agentDir: dir,
    resourceLoader,
    settingsManager,
    sessionManager: SessionManager.inMemory(dir),
    tools: args[args.indexOf("--tools") + 1].split(","),
  });
  t.after(() => session.dispose());
  await session.bindExtensions({ mode: "tui" });
  const expected = ["read", "shepard_complete", "shepard_contact"];
  assert.deepEqual(
    session
      .getAllTools()
      .map((tool) => tool.name)
      .sort(),
    expected,
  );
  assert.deepEqual(session.getActiveToolNames().sort(), expected);
  session.setActiveToolsByName(["write", "bash", "forbidden_extension", "forbidden_late"]);
  assert.deepEqual(session.getActiveToolNames(), []);
});

test("native SDK kickoff and idle guidance apply instructions without executing slash commands", async (t) => {
  const dir = fs.mkdtempSync(join(tmpdir(), "shepard-sdk-test-"));
  writeJSON(join(dir, "assignment.json"), agentAssignment(config, "reader", "/do-not-execute", "parent", dir));
  const settingsManager = SettingsManager.inMemory();
  const permission = permissionProvider(t, dir);
  let release!: () => void;
  const handshake = new Promise<void>((resolve) => {
    release = resolve;
  });
  const connect = permission.service.connectDelegation;
  t.mock.method(
    permission.service,
    "connectDelegation",
    async (...args: Parameters<DelegationService["connectDelegation"]>) => {
      await handshake;
      return connect(...args);
    },
  );
  let commands = 0;
  const resourceLoader = new DefaultResourceLoader({
    cwd: dir,
    agentDir: dir,
    settingsManager,
    noExtensions: true,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
    extensionFactories: [
      (pi) => {
        t.mock.method(pi, "getFlag", () => permission.file);
        child(pi, dir);
        pi.registerCommand("do-not-execute", {
          description: "Sentinel",
          handler: async () => {
            commands++;
          },
        });
      },
    ],
  });
  await resourceLoader.reload();
  const { session } = await createAgentSession({
    cwd: dir,
    agentDir: dir,
    resourceLoader,
    settingsManager,
    sessionManager: SessionManager.inMemory(dir),
    tools: ["read", "shepard_contact", "shepard_complete"],
    model: {
      provider: "provider",
      id: "model",
      name: "Test",
      api: "openai-completions",
      baseUrl: "http://unused.invalid",
      reasoning: false,
      input: ["text"],
      contextWindow: 100000,
      maxTokens: 1000,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    },
  });
  t.after(async () => {
    await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
    session.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const prompts: Array<{ system: string; messages: unknown }> = [];
  // Stop at the actual agent boundary: exercise SDK delivery/hooks, never call a provider.
  t.mock.method(session.modelRuntime, "hasConfiguredAuth", () => true);
  t.mock.method(session.agent, "prompt", async (messages: unknown) => {
    prompts.push({ system: session.systemPrompt, messages });
  });
  const errors: unknown[] = [];
  await session.bindExtensions({ mode: "tui", onError: (error) => errors.push(error) });
  assert.deepEqual(session.getActiveToolNames(), [], "registration cannot enable tools before delegation readiness");
  release();
  await until(() => session.getActiveToolNames().length === 3);
  assert.deepEqual(session.getActiveToolNames().sort(), ["read", "shepard_complete", "shepard_contact"]);
  writeJSON(join(dir, "start.json"), { start: true });
  await until(() => prompts.length === 1 && session.isIdle);
  assert.ok(prompts[0].system.includes(config.agents.reader.instructions));
  assert.match(JSON.stringify(prompts[0].messages), /do-not-execute/);
  post(dir, "to-child", { kind: "guidance", text: "/do-not-execute" });
  await until(() => prompts.length === 2 && session.isIdle);
  assert.ok(prompts[1].system.includes(config.agents.reader.instructions));
  assert.match(JSON.stringify(prompts[1].messages), /Parent guidance/);
  assert.equal(commands, 0);
  assert.deepEqual(errors, []);
});

test("Herdr RPC handles fragmented JSON and rejects mismatched responses", async (t) => {
  const dir = fixture(t);
  let wrongId = false;
  let extraFrame = false;
  let abortOnRequest: AbortController | undefined;
  const { path } = await fakeHerdr(t, dir, (request, socket) => {
    if (abortOnRequest) {
      abortOnRequest.abort();
      return;
    }
    const response = JSON.stringify({ id: wrongId ? "wrong" : request.id, result: { type: "tab_📬" } }).replace(
      "{",
      "{\r",
    );
    const bytes = Buffer.from(response + "\n" + (extraFrame ? "{}\n" : ""));
    const split = bytes.indexOf(Buffer.from("📬")) + 1;
    socket.write(bytes.subarray(0, split));
    setImmediate(() => socket.end(bytes.subarray(split)));
  });
  assert.equal((await rpc(path, "tab.create")).type, "tab_📬");
  wrongId = true;
  await assert.rejects(() => rpc(path, "tab.create"), /identity mismatch/);
  wrongId = false;
  extraFrame = true;
  await assert.rejects(() => rpc(path, "tab.create"), /Unexpected data/);
  abortOnRequest = new AbortController();
  await assert.rejects(() => rpc(path, "tab.create", {}, 10000, abortOnRequest?.signal), /aborted/);
});

test("Herdr RPC rejects a missing socket", async (t) => {
  await assert.rejects(() => rpc(join(fixture(t), "missing.sock"), "tab.create"), { code: "ENOENT" });
});

test("Herdr RPC rejects disconnect before a response", async (t) => {
  const { path } = await fakeHerdr(t, fixture(t), (_request, socket) => {
    socket.end();
  });
  await assert.rejects(() => rpc(path, "tab.create"), /disconnected/);
});

test("launcher rejects a malformed tab response before starting an agent", async (t) => {
  const dir = fixture(t);
  const { requests } = await fakeHerdr(t, dir, (request, socket) => {
    socket.end(JSON.stringify({ id: request.id, result: { type: "other" } }) + "\n");
  });
  await assert.rejects(() => launchPane(dir, dir, []), /did not return a tab/);
  assert.equal(requests.length, 1);
  assert.equal(optionalJSON(join(dir, "start.json")), undefined);
});

test("child handshake deadline expires without task delivery", async (t) => {
  const dir = fixture(t);
  await fakeHerdr(t, dir);
  let clock = Date.now();
  t.mock.method(Date, "now", () => (clock += 10001));
  await assert.rejects(() => launchPane(dir, dir, []), /handshake timed out/);
  assert.equal(optionalJSON(join(dir, "start.json")), undefined);
  assert.ok(optionalJSON(join(dir, "placement.json")));
});

test("unresponsive Herdr RPC reaches its bounded timeout", async (t) => {
  const { path } = await fakeHerdr(t, fixture(t), () => {});
  await assert.rejects(() => rpc(path, "tab.create", {}, 1), /timed out; delivery may have occurred/);
});

test("untrusted default configuration cannot register delegation tools", async (t) => {
  const h = harness(fixture(t));
  t.mock.method(h.pi, "getFlag", () => undefined);
  t.mock.method(h.ctx, "isProjectTrusted", () => false);
  shepard(h.pi);
  await h.emit("session_start");
  assert.match(h.notifications[0], /Trust this project/);
  assert.equal(h.tools.size, 0);
});

test("failed parent initialization cannot advertise an enabled roster", async (t) => {
  const dir = fixture(t);
  const root = join(dir, "shepard", "parent");
  fs.mkdirSync(root, { recursive: true });
  fs.chmodSync(root, 0o777);
  const h = await setupParent(t, dir);
  assert.match(h.notifications[0], /Shepard disabled:.*owned private directory/);
  assert.equal(h.tools.size, 0);
  assert.deepEqual(await h.emit("before_agent_start"), [undefined]);
});

test("parent registers workflows and lists run records without permission tools", async (t) => {
  const h = await setupParent(t);
  const { assignment } = h.run();
  assert.deepEqual(h.notifications, []);
  assert.ok(h.tools.has("shepard_workflow_inspect"));
  assert.ok(![...h.tools.keys()].some((name) => /permission/.test(name)));
  fs.mkdirSync(join(h.root, "a".repeat(65)));
  const listing = (await h.execute("shepard_status", {})).content[0];
  assert.ok(listing.type === "text");
  assert.equal(JSON.parse(listing.text).total, 1);
  assert.equal(JSON.parse(listing.text).runs[0].id, assignment.id);
});

for (const overrides of [{ id: "different" }, { parentSession: "foreign" }]) {
  test(`parent rejects mismatched ${Object.keys(overrides)[0]}`, async (t) => {
    const h = await setupParent(t);
    const { assignment } = h.run(overrides);
    await assert.rejects(() => h.execute("shepard_status", { id: assignment.id }), /not owned/);
    await assert.rejects(() => h.execute("shepard_message", { id: assignment.id, message: "hello" }), /not owned/);
  });
}

test("run listing is capped deterministically by run ID", async (t) => {
  const h = await setupParent(t);
  const ids = Array.from({ length: 51 }, () => h.run().assignment.id).sort();
  const result = (await h.execute("shepard_status", {})).content[0];
  assert.ok(result.type === "text");
  const listing = JSON.parse(result.text);
  assert.equal(listing.total, 51);
  assert.deepEqual(
    listing.runs.map((run: { id: string }) => run.id),
    ids.slice(-50),
  );
});

test("parent guidance tool queues a child letter", async (t) => {
  const h = await setupParent(t);
  const { run, assignment } = h.run();
  await h.execute("shepard_message", { id: assignment.id, message: "Inspect README.md" });
  const records = letters<Message>(run, "to-child");
  assert.equal(records.length, 1);
  assert.equal(records[0].value.kind, "guidance");
  assert.equal(records[0].value.text, "Inspect README.md");
});

test("parent message replies answer questions, never permissions", async (t) => {
  const h = await setupParent(t);
  const { run, assignment } = h.run();
  const question = post(run, "to-parent", { kind: "question", text: "Which file?" });
  const permission = post(run, "permission-requests", { tool: "read", input: { path: "x" } });
  await until(() => h.messages.length === 1);
  const notice = (h.messages[0] as { content: string }).content;
  assert.ok(notice.includes(`Run ID (id): ${assignment.id}`));
  assert.ok(notice.includes(`Question ID (question): ${question}`));
  const call = notice.match(/Reply using shepard_message\(([^\n]+)\)\./);
  assert.ok(call, "question notification supplies the complete reply call");
  const args = JSON.parse(call[1]);
  assert.deepEqual(args, { id: assignment.id, question, message: "<your reply>" });
  await h.execute("shepard_message", { ...args, message: "README.md" });
  assert.deepEqual(readJSON(join(run, "question-answers", `${question}.json`)), { text: "README.md" });
  await assert.rejects(() =>
    h.execute("shepard_message", { id: assignment.id, question: permission, message: "approve" }),
  );
});

test("parent has no permission UI or transport, even with old mailbox records", async (t) => {
  const h = await setupParent(t);
  const { run } = h.run();
  const id = post(run, "permission-requests", { tool: "read", input: {} });
  fs.writeFileSync(join(run, "permission-requests", `${id}.json`), "{");
  await until(() => h.statuses.length > 0);
  assert.equal(h.commands.has("shepard-permissions"), false);
  assert.deepEqual(h.notifications, []);
  assert.equal(fs.existsSync(join(run, "permission-answers")), false);
  assert.equal(fs.existsSync(join(run, "permission-finished")), false);
  assert.ok(h.statuses.every((text) => !String(text).includes("permissions")));
});

test("malformed records do not suppress other child messages or results", async (t) => {
  const h = await setupParent(t);
  const { run, assignment } = h.run();
  fs.writeFileSync(join(mailbox(run, "to-parent"), "bad.json"), "{");
  post(run, "to-parent", { kind: "guidance", text: "wrong direction" });
  post(run, "to-parent", { kind: "progress", text: "valid" });
  const corrupt = join(h.root, "000-corrupt");
  fs.mkdirSync(corrupt, { mode: 0o700 });
  fs.writeFileSync(join(corrupt, "result.json"), "{");
  complete(run, assignment, "result");
  await until(() => h.messages.length >= 2);
  assert.ok(h.notifications.some((text) => text.includes("bad.json")));
  assert.ok(h.notifications.some((text) => text.includes("000-corrupt")));
});

test("completion preview preserves a code point across the truncation boundary", async (t) => {
  const h = await setupParent(t);
  const { run, assignment } = h.run();
  complete(run, assignment, "a".repeat(23998) + "📬end");
  await until(() => h.messages.length > 0);
  const text = (h.messages[0] as { content: string }).content;
  assert.ok(text.includes("📬\n[Truncated; full records:"));
  assert.ok(text.includes(join(run, "result.json")));
});

test("status previews count code points rather than UTF-16 units", async (t) => {
  const h = await setupParent(t);
  const { run, assignment } = h.run();
  const value = "📬".repeat(13000);
  complete(run, assignment, value);
  const result = (await h.execute("shepard_status", { id: assignment.id })).content[0];
  assert.ok(result.type === "text");
  assert.equal(JSON.parse(result.text).result, value);
});

test("parent reload skips consumed payloads but receives new messages", async (t) => {
  const h = await setupParent(t);
  const { run, assignment } = h.run();
  const id = post(run, "to-parent", { kind: "progress", text: "before reload" });
  complete(run, assignment, "result");
  await until(() => h.messages.length >= 2);
  fs.writeFileSync(join(run, "to-parent", `${id}.json`), "{");
  const ticks = h.statuses.length;
  await until(() => h.statuses.length > ticks);
  assert.equal(h.messages.length, 2);
  assert.deepEqual(h.notifications, []);
  await h.emit("session_shutdown");
  const restored = await setupParent(t, h.dir, h.entries);
  await until(() => restored.statuses.length > 0);
  assert.equal(restored.messages.length, 0);
  assert.deepEqual(restored.notifications, []);
  assert.match(JSON.stringify(await restored.execute("shepard_status", { id: assignment.id })), /result/);
  post(run, "to-parent", { kind: "progress", text: "after reload" });
  await until(() => restored.messages.length > 0);
  assert.equal(restored.messages.length, 1);
});

for (const outcome of ["agent_settled", "session_shutdown", "error", "complete"]) {
  test(`parent is notified of ${outcome} without inferring task success or polling`, async (t) => {
    const dir = fs.mkdtempSync(join(tmpdir(), "shepard-attention-test-"));
    const parent = await setupParent(t, dir);
    const { run } = parent.run();
    const h = harness(parent.dir, "child");
    permissionProvider(t, parent.dir);
    child(h.pi, run);
    t.after(async () => {
      await h.emit("session_shutdown");
      fs.rmSync(dir, { recursive: true, force: true });
    });
    await h.emit("session_start");
    writeJSON(join(run, "start.json"), { start: true });
    await until(() => h.messages.length === 1);
    await h.emit("agent_start");
    const ticks = parent.statuses.length;
    await until(() => parent.statuses.length > ticks);
    assert.equal(parent.messages.length, 0, "a working child is not presumed to have failed");
    if (outcome === "error") post(run, "to-child", { kind: "progress", text: "invalid direction" });
    else {
      if (outcome === "complete") await h.execute("shepard_complete", { result: "done" });
      await h.emit(outcome === "complete" ? "agent_settled" : outcome);
    }
    await until(() => parent.messages.length > 0);
    assert.equal(summary(run).task, outcome === "complete" ? "complete" : "incomplete");
    assert.match(
      JSON.stringify(parent.messages),
      outcome === "complete" ? /explicitly completed/ : /Attention:.*incomplete/,
    );
    assert.equal(parent.messages.length, 1);
    const seenTicks = parent.statuses.length;
    await until(() => parent.statuses.length > seenTicks);
    assert.equal(parent.messages.length, 1, "heartbeat ticks do not repeat attention notices");
    await parent.emit("session_shutdown");
    const restored = await setupParent(t, parent.dir, parent.entries);
    await until(() => restored.statuses.length > 0);
    assert.equal(restored.messages.length, 0, "reload does not replay an attention notice");
  });
}

test("summary rejects malformed child activity records", (t) => {
  const h = setupChild(t);
  writeJSON(join(h.dir, "child.json"), { activity: "not-an-activity", at: Date.now() });
  assert.throws(() => summary(h.dir), /must be equal to constant/);
});

test("malformed child readiness cannot trigger task delivery", async (t) => {
  const dir = fixture(t);
  await fakeHerdr(t, dir);
  writeJSON(join(dir, "child.json"), { activity: "ready", at: "not-a-timestamp" });
  await assert.rejects(() => launchPane(dir, dir, []), /data\/at must be number/);
  assert.equal(optionalJSON(join(dir, "start.json")), undefined);
});

test("launcher creates an unfocused tab in the caller workspace and starts a ready child", async (t) => {
  const dir = fixture(t);
  const { requests } = await fakeHerdr(t, dir);
  writeJSON(join(dir, "child.json"), { activity: "ready", at: Date.now() });
  await launchPane(dir, dir, ["--no-tools"]);
  assert.equal(requests[0].params.focus, false);
  assert.equal(requests[0].params.workspace_id, "w-test");
  assert.deepEqual(requests[0].params.env, { PI_SHEPARD_RUN_DIR: dir, PI_PERMISSION_DELEGATION_REQUIRED: "1" });
  assert.equal(requests[1].params.pane_id, "w-test:p1");
  assert.deepEqual(readJSON(join(dir, "start.json")), { start: true });
});

for (const expired of [false, true]) {
  test(`shell-readiness retry ${expired ? "stops at its deadline" : "succeeds before its deadline"}`, async (t) => {
    const dir = fixture(t);
    let clock = Date.now();
    t.mock.method(Date, "now", () => clock);
    let starts = 0;
    await fakeHerdr(t, dir, (request, socket) => {
      if (request.method !== "agent.start" || starts++ > 0) return false;
      if (expired) clock += 10001;
      socket.end(JSON.stringify({ id: request.id, error: "pane is not an available shell" }) + "\n");
    });
    writeJSON(join(dir, "child.json"), { activity: "ready", at: Date.now() });
    const launch = launchPane(dir, dir, []);
    if (expired) await assert.rejects(() => launch, /not an available shell/);
    else {
      await launch;
      assert.ok(optionalJSON(join(dir, "start.json")));
    }
    assert.equal(starts, expired ? 1 : 2);
  });
}

for (const [reply, error] of [
  [{ error: "not retryable" }, /not retryable/],
  [{ result: { type: "agent_started", agent: { pane_id: "wrong" } } }, /identity mismatch/],
] as const) {
  test(`launch rejects ${error.source} without retrying`, async (t) => {
    const dir = fixture(t);
    const { requests } = await fakeHerdr(t, dir, (request, socket) => {
      if (request.method !== "agent.start") return false;
      socket.end(JSON.stringify({ id: request.id, ...reply }) + "\n");
    });
    await assert.rejects(() => launchPane(dir, dir, []), error);
    assert.equal(requests.filter((request) => request.method === "agent.start").length, 1);
    assert.equal(optionalJSON(join(dir, "start.json")), undefined);
  });
}

test("child startup error preserves the pane without sending a task", async (t) => {
  const dir = fixture(t);
  await fakeHerdr(t, dir);
  writeJSON(join(dir, "child.json"), { activity: "error", error: "permission service missing", at: Date.now() });
  await assert.rejects(() => launchPane(dir, dir, []), /permission service missing/);
  assert.equal(optionalJSON(join(dir, "start.json")), undefined);
  assert.ok(optionalJSON(join(dir, "placement.json")), "failure preserves inspection metadata");
});

test("delegation records launch failure and warns against blind retries", async (t) => {
  const parent = await setupParent(t);
  await fakeHerdr(t, parent.dir, (request, socket) => {
    socket.end(JSON.stringify({ id: request.id, error: "launch rejected" }) + "\n");
  });
  await assert.rejects(
    () => parent.execute("shepard_delegate", { agent: "reader", task: "test" }),
    /Pane is preserved; do not blindly retry/,
  );
  const runs = fs.readdirSync(parent.root);
  assert.equal(runs.length, 1);
  const assignment = readJSON<Assignment>(join(parent.root, runs[0], "assignment.json"));
  assert.deepEqual(assignment.agent.extensions, [fs.realpathSync(join(parent.dir, "ext.ts"))]);
  assert.match(readJSON<{ error: string }>(join(parent.root, runs[0], "launch-error.json")).error, /launch rejected/);
});
