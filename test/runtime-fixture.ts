import type test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Catalog } from "../src/catalog.ts";
import { Runtime, type Host } from "../src/runtime.ts";
import { childExtension } from "../src/child.ts";
import type { NativeAdapter } from "../src/herdr.ts";
import type { Binding } from "../src/bridge.ts";
import type { TaskRecord } from "../src/types.ts";
import { fakePi, fakePermissions, until, agent } from "./harness.ts";

export function assertCompleted(runtime: Runtime, id: string, response: string) {
  const task = runtime.get(id);
  assert.ok(task.kind === "child" && task.status === "completed");
  assert.equal(task.taskId, id);
  assert.equal(task.response, response);
}
const contract =
  'export const description="test";export const inputSchema={type:"object",additionalProperties:false};export const outputSchema={type:"object"};';
export async function fixture(
  t: test.TestContext,
  options: {
    limit?: number;
    delay?: boolean;
    fail?: boolean;
    permissionDelay?: boolean;
    permissionFailure?: boolean;
  } = {},
) {
  const home = await mkdtemp(join(tmpdir(), "shp-runtime-"));
  await mkdir(join(home, "agents"));
  await mkdir(join(home, "workflows"));
  await writeFile(join(home, "agents/test.json"), JSON.stringify(agent));
  await writeFile(join(home, "settings.json"), JSON.stringify({ maxConcurrentChildren: options.limit ?? 8 }));
  const children = new Map<string, ReturnType<typeof fakePi>>(),
    bindings = new Map<string, Binding>(),
    permissions = new Map<string, ReturnType<typeof fakePermissions>>();
  const closed: string[] = [],
    history: TaskRecord[] = [],
    notices: { task: Parameters<Host["notify"]>[0]; trigger: boolean }[] = [],
    diagnostics: string[] = [];
  const releasePermission = new Map<string, () => void>();
  let recordingFailure = false;
  function makeHost(branch: TaskRecord[]): Host {
    const host: Host = {
      sessionId: "parent",
      cwd: process.cwd(),
      instructionDirectory: join(home, "sessions", "parent"),
      history: () => branch,
      visible: (id) =>
        branch.some(
          (record) =>
            record.taskId === id &&
            record.parentSessionId === host.sessionId &&
            (record.kind === "child" || record.kind === "workflow"),
        ),
      record: (task, initial) => {
        if (!initial && !host.visible(task.taskId)) return false;
        if (branch === history && recordingFailure) throw new Error("native append failed");
        branch.push(structuredClone(task));
        if (branch !== history) history.push(structuredClone(task));
        return true;
      },
      notify: (task, trigger) => {
        if (host.visible(task.taskId)) notices.push({ task, trigger });
      },
      diagnostic: (error) => diagnostics.push(error),
    };
    return host;
  }
  const host = makeHost(history);
  const panes: NativeAdapter = {
    checkParent: () => {},
    open: async (input, owned) => {
      owned({ kind: "pane", id: "pane-" + input.binding.taskId, open: true });
      bindings.set(input.binding.taskId, input.binding);
      if (options.fail) throw new Error("Herdr startup failed after pane creation");
      const child = fakePi(input.binding),
        permission = fakePermissions(input.binding);
      children.set(input.binding.taskId, child);
      permissions.set(input.binding.taskId, permission);
      const connect = permission.service.connectDelegation;
      if (options.permissionDelay)
        permission.service.connectDelegation = (...args) =>
          new Promise((resolve, reject) => {
            releasePermission.set(input.binding.taskId, () => {
              void connect(...args).then(resolve, reject);
            });
          });
      if (options.permissionFailure)
        permission.service.connectDelegation = async () => {
          throw new Error("documented permission initialization failed");
        };
      childExtension(child.pi, input.binding, async () => permission.provider);
      if (!options.delay) await child.emit("session_start");
    },
    probeShutdown: async () => true,
    close: async (resource) => {
      closed.push(resource.id);
    },
  };
  const runtime = new Runtime(host, new Catalog(home, () => {}), panes);
  t.after(async () => {
    await runtime.dispose();
    for (const child of children.values()) await child.emit("session_shutdown", { reason: "quit" });
    await rm(home, { recursive: true, force: true });
  });
  const start = (prompt: string) => runtime.start("test", prompt, "Test session").then(({ taskId }) => taskId);
  const running = async (id?: string) => {
    const taskId = id ?? (await start("assigned prompt"));
    await until(() => runtime.get(taskId).status === "running");
    return { id: taskId, child: children.get(taskId)! };
  };
  return {
    runtime,
    host,
    home,
    panes,
    children,
    permissions,
    closed,
    history,
    notices,
    diagnostics,
    releasePermission,
    bindings,
    start,
    running,
    failRecording: (fail: boolean) => {
      recordingFailure = fail;
    },
    complete: async (id: string, response = "done") => {
      const { child } = await running(id);
      return child.tool("shepard_complete", { response });
    },
    settled: async (id: string) => {
      await runtime.wait([id], 1000);
      return runtime.get(id);
    },
    restore: (branch: TaskRecord[] = history) => {
      const restoredHost = branch === history ? host : makeHost(branch);
      const restored = new Runtime(restoredHost, new Catalog(home, () => {}), panes, branch);
      t.after(() => restored.dispose());
      return restored;
    },
    workflow: async (body: string, name = "case") => {
      const directory = join(home, "workflows", name),
        path = join(directory, "workflow.mjs");
      await mkdir(directory);
      await writeFile(path, contract + body);
      const module = await import(pathToFileURL(path).href);
      return { id: await runtime.workflow(name, {}), module };
    },
  };
}
