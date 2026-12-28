import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";

import type { TObject, TString } from "typebox";
import { Ajv } from "ajv";
import { createAgentSession, getAgentDir, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";

import shepard from "../src/index.ts";
import { Runtime, HISTORY_TYPE } from "../src/runtime.ts";
import { Herdr } from "../src/herdr.ts";
import { childExtension } from "../src/child.ts";
import { connect, type Binding, type ChildMethods } from "../src/bridge.ts";
import { Catalog } from "../src/catalog.ts";
import {
  isReference,
  parseRecord,
  type Progress,
  type Question,
  type TaskDetail,
  type TaskSummary,
} from "../src/types.ts";
import {
  busyError,
  captureServer,
  deferred,
  fakePi,
  fakePermissions,
  until,
  tempDir,
  testEnv,
  resources,
  binding,
  agent,
} from "./harness.ts";

// Capture before all test mocks: nested mock cleanup can leave an earlier fixture wrapper installed.
const openNative = Herdr.prototype.open;

function branchIds(manager: SessionManager): string[] {
  return manager.getBranch().map((entry) => entry.id);
}
function holdCall(t: test.TestContext) {
  const { gate, release } = deferred(t);
  const wait = t.mock.fn(() => gate);
  return { wait, entered: () => wait.mock.callCount() > 0, release };
}
async function invokeWorkflow(f: Awaited<ReturnType<typeof running>>, name: string, source: string) {
  const directory = join(f.home, ".pi/agent/shepard/workflows", name);
  await mkdir(directory, { recursive: true });
  const file = join(directory, "workflow.mjs");
  await writeFile(file, source);
  const invoked = (await f.tool("shepard_workflow", { name, args: {} })).details as { taskId: string };
  return { invoked, module: await import(pathToFileURL(file).href) };
}

function boundFactory(t: test.TestContext, encoded: string) {
  const previous = process.env.SHEPARD_BINDING,
    fake = fakePi(binding);
  process.env.SHEPARD_BINDING = encoded;
  t.after(() => {
    if (previous === undefined) delete process.env.SHEPARD_BINDING;
    else process.env.SHEPARD_BINDING = previous;
  });
  t.after(() => fake.emit("session_shutdown", { reason: "quit" }).then(() => {}));
  return fake;
}
async function parent(
  t: test.TestContext,
  manager = SessionManager.inMemory(process.cwd()),
  configure?: (fake: ReturnType<typeof fakePi>) => void,
) {
  const fake = fakePi(binding);
  Object.assign(fake.ctx, {
    sessionManager: manager,
    modelRegistry: {
      find: () => ({ provider: "p", id: "m" }),
      hasConfiguredAuth: () => true,
    },
  });
  fake.pi.appendEntry = (type, data) => {
    manager.appendCustomEntry(type, data);
  };
  configure?.(fake);
  shepard(fake.pi);
  await fake.emit("session_start");
  t.after(() => fake.emit("session_shutdown", { reason: "quit" }).then(() => {}));
  return { ...fake, manager };
}
async function historical(t: test.TestContext) {
  const manager = SessionManager.inMemory(process.cwd());
  const task: TaskDetail = {
    taskId: "kept",
    kind: "child",
    parentSessionId: manager.getSessionId(),
    status: "completed",
    response: "response".repeat(20000),
    activity: "idle",
    connection: "connected",
    agent: "test",
    model: "p/m",
    cwd: process.cwd(),
    sessionId: "native-child",
    sessionFile: "/native/child.jsonl",
    resource: { kind: "pane", id: "pane", open: true },
    questions: [],
    progress: [],
    children: [],
  };
  const kept = manager.appendCustomEntry(HISTORY_TYPE, task);
  manager.appendCustomEntry(HISTORY_TYPE, { ...task, taskId: "abandoned" });
  manager.branch(kept);
  manager.appendCompaction("compacted conversation", null, 1000);
  return { ...(await parent(t, manager)), task };
}
async function installTestAgent(t: test.TestContext) {
  const home = await tempDir(t);
  testEnv(t, "HOME", home);
  const directory = join(home, ".pi/agent/shepard/agents");
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "test.json"), JSON.stringify({ ...agent, tools: [] }));
  return home;
}
async function startChild(f: ReturnType<typeof fakePi>, prompt: string, name = "Test session") {
  const { details } = await f.tool("shepard_start", { agent: "test", name, prompt });
  const { taskId } = details as { taskId: string };
  return { taskId };
}
async function running(
  t: test.TestContext,
  configure?: (fake: ReturnType<typeof fakePi>) => void,
  manager?: SessionManager,
) {
  const home = await installTestAgent(t);
  let child!: ReturnType<typeof fakePi>;
  let launch!: Binding;
  const children = new Map<string, ReturnType<typeof fakePi>>();
  t.mock.method(Herdr.prototype, "checkParent", () => {});
  const open = t.mock.method(
    Herdr.prototype,
    "open",
    async (input: Parameters<Herdr["open"]>[0], owned: Parameters<Herdr["open"]>[1]) => {
      owned({ kind: "pane", id: "owned-pane", open: true });
      launch = input.binding;
      child = fakePi(input.binding);
      children.set(input.binding.taskId, child);
      const permission = fakePermissions(input.binding);
      childExtension(child.pi, input.binding, async () => permission.provider);
      await child.emit("session_start");
    },
  );
  const f = await parent(t, manager, configure);
  const anchor = f.manager.appendCustomEntry("anchor", {});
  const started = await startChild(f, "assignment");
  await until(async () => ((await f.tool("shepard_inspect", started)).details as TaskDetail).status === "running");
  t.after(async () => {
    for (const child of children.values()) await child.emit("session_shutdown", { reason: "quit" });
  });
  return {
    ...f,
    home,
    child,
    id: started.taskId,
    anchor,
    launch,
    children,
    open,
  };
}
test("private package lookup failure is safe in history, inspect, wait and workflow outcomes", async (t) => {
  const f = await running(t);
  const marker = "SYNTHETIC-CREDENTIAL-MARKER";
  const source = `git:https://fixture:${marker}@example.invalid/team/package@v1`;
  const user = join(f.home, ".pi/agent");
  testEnv(t, "PI_PACKAGE_DIR");
  testEnv(t, "PI_OFFLINE");
  testEnv(t, "PI_CODING_AGENT_DIR", user);
  await writeFile(join(user, "settings.json"), JSON.stringify({ packages: [source] }));
  await writeFile(join(user, "shepard/agents/test.json"), JSON.stringify({ ...agent, disabledExtensions: [source] }));
  const native = t.mock.fn(async () => assert.fail("unexpected native launch"));
  const herdr = new Herdr(native, { env: "1", workspace: "w", pane: "p" });
  t.mock.method(Herdr.prototype, "open", openNative.bind(herdr));
  const { invoked } = await invokeWorkflow(
    f,
    "lookup",
    `export const description="lookup",inputSchema={},outputSchema={};
    export default ctx=>ctx.run("lookup",{agent:"test",prompt:"never dispatched"});`,
  );
  const waited = await f.tool("shepard_wait", { taskIds: [invoked.taskId], timeoutMs: 3000 });
  const workflow = await f.tool("shepard_inspect", invoked);
  const task = workflow.details as TaskDetail;
  assert.ok(task.kind === "workflow" && task.status === "completed");
  const child = await f.tool("shepard_inspect", { taskId: task.children[0] });
  for (const result of [task.result, child.details]) {
    assert.match(JSON.stringify(result), /Missing Pi package source/);
  }
  for (const surface of [f.manager.getBranch(), child, workflow, waited, f.diagnostics, f.notifications])
    assert.ok(!JSON.stringify(surface).includes(marker), "credential must not leave the resolver boundary");
  assert.equal(native.mock.callCount(), 0);
});
test("environment-bound factory exposes only child tools", (t) => {
  const f = boundFactory(t, JSON.stringify(binding));
  shepard(f.pi);
  assert.deepEqual([...f.tools.keys()].sort(), ["shepard_ask", "shepard_complete", "shepard_progress"]);
});
for (const [name, encoded] of Object.entries({
  empty: "",
  missing: "{}",
  nonstring: JSON.stringify({ ...binding, taskId: 7 }),
  "empty-field": JSON.stringify({ ...binding, model: "" }),
}))
  test("environment-bound factory rejects " + name + " identity", (t) => {
    const f = boundFactory(t, encoded);
    assert.throws(() => shepard(f.pi), /Invalid SHEPARD_BINDING launch identity/);
    assert.deepEqual([...f.tools.keys()], []);
  });
for (const fault of ["lookup", "auth"])
  test("parent model validation rejects " + fault + " unavailability", async (t) => {
    const f = await running(t);
    if (fault === "lookup")
      t.mock.method(f.ctx.modelRegistry, "find", (provider: string, id: string) => {
        assert.equal(provider, "p");
        assert.equal(id, "m");
        return undefined;
      });
    else t.mock.method(f.ctx.modelRegistry, "hasConfiguredAuth", () => false);
    await assert.rejects(startChild(f, "never"), /Configured model unavailable/);
    const catalog = (await f.tool("shepard_catalog", {})).details as {
      agents: object[];
      diagnostics: { error: string }[];
    };
    assert.deepEqual(catalog.agents, []);
    assert.match(catalog.diagnostics[0].error, /Configured model unavailable/);
    const list = (await f.tool("shepard_list", {})).details as {
      tasks: { taskId: string }[];
    };
    assert.deepEqual(
      list.tasks.map((t) => t.taskId),
      [f.id],
    );
  });
test("roles expose their exact tool contracts", async (t) => {
  const f = await running(t);
  const expected: Record<string, string[]> = {
    shepard_catalog: [],
    shepard_start: ["agent", "name", "prompt"],
    shepard_workflow: ["name", "args"],
    shepard_list: [],
    shepard_inspect: ["taskId"],
    shepard_wait: ["taskIds", "timeoutMs"],
    shepard_send: ["taskId", "message"],
    shepard_reply: ["taskId", "questionId", "message"],
    shepard_interrupt: ["taskId"],
    shepard_stop: ["taskId"],
    shepard_close: ["taskId"],
  };
  assert.deepEqual([...f.tools.keys()].sort(), Object.keys(expected).sort());
  for (const [name, keys] of Object.entries(expected)) {
    const schema = f.tools.get(name)!.parameters as TObject & {
      additionalProperties?: boolean;
    };
    assert.deepEqual(Object.keys(schema.properties ?? {}).sort(), keys.sort());
    assert.equal(schema.additionalProperties, false);
  }
  const start = f.tools.get("shepard_start")!;
  const schema = start.parameters as TObject<{ name: TString }>;
  assert.deepEqual([...schema.required!].sort(), ["agent", "name", "prompt"]);
  assert.equal(schema.properties.name.type, "string");
  assert.deepEqual(
    [...f.tools.values()].filter((tool) => tool.prepareArguments).map((tool) => tool.name),
    ["shepard_start"],
  );
  const input = { agent: "test", prompt: "assignment" };
  const named = { ...input, name: "  Review tests  " };
  assert.throws(() => start.prepareArguments!({ ...input, name: 42 }), /name/);
  assert.equal(start.prepareArguments!(input), input);
  assert.equal(start.prepareArguments!(named), named);
  assert.deepEqual([...f.child.tools.keys()].sort(), ["shepard_ask", "shepard_complete", "shepard_progress"]);
});
test("native Pi rejects invalid start arguments without coercing a supplied name", async (t) => {
  const home = await installTestAgent(t);
  testEnv(t, "SHEPARD_BINDING");
  const start = t.mock.method(Runtime.prototype, "start");
  t.mock.method(Herdr.prototype, "checkParent", () => {});
  const open = t.mock.method(Herdr.prototype, "open", async (_input: Parameters<Herdr["open"]>[0]) => {});
  const settingsManager = SettingsManager.inMemory({});
  const { session } = await createAgentSession({
    cwd: home,
    agentDir: home,
    settingsManager,
    sessionManager: SessionManager.inMemory(home),
    resourceLoader: await resources(home, { settingsManager, extensionFactories: [shepard] }),
  });
  const runner = session.extensionRunner;
  t.after(async () => {
    try {
      await runner.emit({ type: "session_shutdown", reason: "quit" });
    } finally {
      session.dispose();
    }
  });
  const registry = runner.getModelRegistry();
  const model = registry.getAll()[0];
  assert.ok(model);
  t.mock.method(registry, "find", () => model);
  t.mock.method(registry, "hasConfiguredAuth", () => true);
  await session.bindExtensions({});
  const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  session.agent.state.messages = [
    {
      role: "assistant",
      content: [],
      api: model.api,
      provider: model.provider,
      model: model.id,
      stopReason: "toolUse",
      timestamp: 0,
      usage: { ...usage, totalTokens: 0, cost: { ...usage, total: 0 } },
    },
  ];
  assert.ok(session.getActiveToolNames().includes("shepard_start"));
  const { executeTool } = runner.createToolContext("parent-call", undefined);
  const input = { agent: "test", prompt: "assignment" };
  const accepted: string[] = [];
  async function reject(args: unknown, diagnostic: RegExp) {
    const outcome = await executeTool("shepard_start", args);
    assert.equal(outcome.isError, true);
    const error = outcome.result.content[0];
    assert.ok(error?.type === "text");
    assert.match(error.text.split("\n\n", 1)[0], diagnostic);
    assert.equal(start.mock.callCount(), accepted.length);
    assert.equal(open.mock.callCount(), accepted.length);
  }
  await reject(input, /\bname\b/);
  await reject({ ...input, name: "Review tests", model: "p/other" }, /\bmodel\b/);
  for (const [raw, name] of [
    [null, "null"],
    [42, "42"],
    [true, "true"],
    [false, "false"],
  ] as const) {
    await reject({ ...input, name: raw }, /name/);
    const outcome = await executeTool("shepard_start", { ...input, name });
    assert.equal(outcome.isError, false);
    const { taskId } = outcome.result.details as { taskId: string };
    assert.ok(taskId);
    accepted.push(taskId);
    await until(() => open.mock.callCount() === accepted.length);
    const [launch] = open.mock.calls.at(-1)!.arguments;
    assert.equal(launch.binding.taskId, taskId);
    assert.equal(launch.name, name);
  }
  assert.equal(start.mock.callCount(), accepted.length);
  const listed = await executeTool("shepard_list", {});
  assert.equal(listed.isError, false);
  const { tasks } = listed.result.details as { tasks: TaskSummary[] };
  assert.deepEqual(
    tasks.map(({ taskId }) => taskId),
    accepted,
  );
});
test("registered wait schema accepts boundaries and rejects invalid timeouts", async (t) => {
  const f = await parent(t),
    accepts = new Ajv().compile(f.tools.get("shepard_wait")!.parameters);
  assert.equal(accepts({ taskIds: ["task"], timeoutMs: 1 }), true);
  assert.equal(accepts({ taskIds: ["task"], timeoutMs: 2147483647 }), true);
  assert.equal(accepts({ taskIds: ["task"], timeoutMs: 0 }), false);
  assert.equal(accepts({ taskIds: ["task"], timeoutMs: 1.5 }), false);
  assert.equal(accepts({ taskIds: ["task"], timeoutMs: 2147483648 }), false);
  assert.equal(accepts({ taskIds: ["task"], timeoutMs: Number.MAX_SAFE_INTEGER }), false);
  assert.equal(accepts({ taskIds: [], timeoutMs: 1 }), false);
});
test("cold initialization failure withdraws state and preserves its original cause", async (t) => {
  const f = await historical(t);
  await f.emit("session_shutdown", { reason: "reload" });
  const failure = new Error("injected history failure");
  const patched = t.mock.method(f.manager, "getBranch", () => {
    throw failure;
  });
  await assert.rejects(f.emit("session_start"), (error) => error === failure);
  patched.mock.restore();
  await assert.rejects(
    f.tool("shepard_list", {}),
    (error) => error instanceof Error && error.cause === failure && /injected history failure/.test(error.message),
  );
  await f.emit("session_start");
  assert.equal(((await f.tool("shepard_list", {})).details as { tasks: unknown[] }).tasks.length, 1);
});
test("cancelled navigation leaves the live owner and binding intact", async (t) => {
  const f = await running(t);
  const disposal = t.mock.method(Runtime.prototype, "dispose");
  const before = f.manager.getLeafId();
  await f.emit("session_before_tree", {});
  // No post-tree event: another native handler cancelled navigation.
  assert.equal(f.manager.getLeafId(), before);
  assert.equal(disposal.mock.callCount(), 0);
  await f.child.tool("shepard_progress", { message: "still connected" });
  const task = (await f.tool("shepard_inspect", { taskId: f.id })).details as TaskDetail;
  assert.ok(task.kind === "child" && task.connection === "connected");
  assert.equal(task.progress.at(-1)?.message, "still connected");
});
test("older retained references expose live outcomes and questions without history backfill", async (t) => {
  const f = await running(t);
  const older = f.manager
    .getBranch()
    .find(
      (entry) =>
        entry.type === "custom" && entry.customType === HISTORY_TYPE && (entry.data as TaskDetail).taskId === f.id,
    )!.id;
  await f.child.tool("shepard_complete", { response: "accepted live outcome" });
  await f.child.tool("shepard_progress", { message: "omitted progress" });
  const asking = f.child.tool("shepard_ask", {
    question: "post-task question",
  });
  void asking.catch(() => {});
  await until(
    async () => ((await f.tool("shepard_inspect", { taskId: f.id })).details as TaskDetail).questions.length === 1,
  );
  const waited = (await f.tool("shepard_wait", { taskIds: [f.id], timeoutMs: 1000 })).details as {
    tasks: TaskDetail[];
  };
  const questionId = waited.tasks[0].questions[0].questionId;
  f.manager.branch(older);
  const before = branchIds(f.manager);
  await f.emit("session_tree");
  const live = (await f.tool("shepard_inspect", { taskId: f.id })).details as TaskDetail;
  assert.ok(live.kind === "child" && live.status === "completed" && live.connection === "connected");
  assert.equal(live.response, "accepted live outcome");
  assert.equal(live.questions[0].state, "pending");
  assert.deepEqual(branchIds(f.manager), before);
  await f.child.tool("shepard_progress", { message: "current branch progress" });
  await f.tool("shepard_reply", {
    taskId: f.id,
    questionId,
    message: "answer",
  });
  await asking;
  await f.tool("shepard_send", {
    taskId: f.id,
    message: "same native session",
  });
  assert.equal(f.child.messages.at(-1), "same native session");
  await f.emit("session_shutdown", { reason: "reload" });
  await f.emit("session_start");
  const recovered = (await f.tool("shepard_inspect", { taskId: f.id })).details as TaskDetail;
  assert.equal(recovered.status, "queued");
  assert.equal("response" in recovered, false);
  assert.deepEqual(
    recovered.progress.map((progress) => progress.message),
    ["current branch progress"],
  );
  assert.ok(recovered.kind === "child" && recovered.connection === "disconnected");
});
test("native compaction retains only active-branch task references", async (t) => {
  const f = await historical(t),
    list = await f.tool("shepard_list", {});
  assert.deepEqual(
    (list.details as { tasks: { taskId: string }[] }).tasks.map((t) => t.taskId),
    ["kept"],
  );
  const inspected = (await f.tool("shepard_inspect", { taskId: "kept" })).details as TaskDetail;
  assert.ok(inspected.kind === "child" && inspected.status === "completed");
  assert.deepEqual(inspected.resource, { kind: "pane", id: "pane", open: true });
  const retained = f.manager
    .getBranch()
    .filter((entry) => entry.type === "custom" && entry.customType === HISTORY_TYPE);
  assert.equal(retained.length, 1);
  assert.ok(retained[0].type === "custom");
  assert.deepEqual(retained[0].data, f.task);
  await assert.rejects(f.tool("shepard_inspect", { taskId: "abandoned" }), /Unknown owned/);
});
function toolJson({ content: [item] }: Awaited<ReturnType<ReturnType<typeof fakePi>["tool"]>>) {
  assert.ok(item?.type === "text");
  return JSON.parse(item.text);
}
async function compactNameHistory(t: test.TestContext, manager: SessionManager) {
  const f = await running(t, undefined, manager);
  await writeFile(join(f.home, ".pi/agent/shepard/settings.json"), '{"maxConcurrentChildren":1}');
  const anchor = manager.getLeafId();
  assert.ok(anchor);
  const { taskId: abandoned } = await startChild(f, "Not on the selected branch", "Abandoned name");
  const malformed = manager.appendCustomEntry(HISTORY_TYPE, {
    ...replayChild,
    taskId: abandoned,
    parentSessionId: manager.getSessionId(),
    initialName: "\uD800",
  });
  manager.branch(anchor);
  await f.child.tool("shepard_complete", { response: "direct" });
  const { invoked } = await invokeWorkflow(
    f,
    "name-recovery",
    `
    export const description = "name recovery", inputSchema = {}, outputSchema = {}, retainChildren = true;
    export default async ctx => {
      const [named, defaulted] = await Promise.all([
        ctx.run("named", { agent: "test", name: "Test session", prompt: "Explicit name" }),
        ctx.run("defaulted", { agent: "test", prompt: "Default name" })
      ]);
      return { named: named.taskId, defaulted: defaulted.taskId };
    };
  `,
  );
  const inspect = async () => (await f.tool("shepard_inspect", invoked)).details as TaskDetail;
  await until(async () => (await inspect()).children.length === 2);
  for (const id of (await inspect()).children) {
    await waitForStatus(f, id, "running");
    await f.children.get(id)!.tool("shepard_complete", { response: "step" });
  }
  const {
    tasks: [workflow],
  } = (await f.tool("shepard_wait", { taskIds: [invoked.taskId], timeoutMs: 1000 })).details as {
    tasks: TaskDetail[];
  };
  assert.ok(workflow.kind === "workflow" && workflow.status === "completed");
  const { named, defaulted } = workflow.result as { named: string; defaulted: string };
  manager.appendCustomEntry(HISTORY_TYPE, {
    ...replayChild,
    taskId: "legacy",
    parentSessionId: manager.getSessionId(),
  });
  const kept = manager.appendMessage({ role: "user", content: "Recover the task names", timestamp: 1 });
  const compacted = manager.appendCompaction("compacted conversation", kept, 1000);
  assert.notEqual(f.id, named, "the two children with the same name have different task IDs");
  const expected = [
    [f.id, "Test session"],
    [named, "Test session"],
    [defaulted, "test"],
    [workflow.taskId],
    ["legacy"],
  ];
  return { f, expected: expected.sort(), abandoned, malformed, compacted };
}
async function checkNameViews(view: ReturnType<typeof fakePi>, expected: string[][], abandoned: string) {
  const pair = (task: { taskId: string; initialName?: string }) =>
    Object.hasOwn(task, "initialName") ? [task.taskId, task.initialName] : [task.taskId];
  assert.deepEqual(
    toolJson(await view.tool("shepard_list", {}))
      .tasks.map(pair)
      .sort(),
    expected,
  );
  for (const entry of expected) {
    assert.deepEqual(pair(toolJson(await view.tool("shepard_inspect", { taskId: entry[0] }))), entry);
  }
  await assert.rejects(view.tool("shepard_inspect", { taskId: abandoned }), /current branch|Unknown owned/);
  const [{ message }] = (await view.emit("before_agent_start")) as { message: { content: string } }[];
  const [header, ...rows] = message.content.split("\n");
  assert.match(header, /^Delegated tasks: 5\. Complete task records:/);
  assert.deepEqual(rows.map((row) => pair(JSON.parse(row))).sort(), expected);
}
test("model-visible name/ID recovery after live compaction and reopening a Pi session file", async (t) => {
  const manager = SessionManager.create(process.cwd(), await tempDir(t));
  manager.appendMessage({ role: "user", content: "Delegate the review", timestamp: 0 });
  const file = manager.getSessionFile();
  assert.ok(file && (await stat(file)).isFile());
  const { f, expected, abandoned, malformed, compacted } = await compactNameHistory(t, manager);
  await checkNameViews(f, expected, abandoned);
  await f.emit("session_shutdown", { reason: "quit" });

  const reopened = SessionManager.open(file);
  assert.equal(reopened.getLeafId(), compacted);
  await checkNameViews(await parent(t, reopened), expected, abandoned);
  assert.equal(f.open.mock.callCount(), 3, "only the visible direct child and two workflow children launched");

  const rejectedBranch = SessionManager.open(file);
  rejectedBranch.branch(malformed);
  await assert.rejects(parent(t, rejectedBranch), /Invalid Shepard replay record: initialName/);
});
test("truncated output points to native history and retains full details", async (t) => {
  const f = await historical(t),
    result = await f.tool("shepard_inspect", { taskId: "kept" }),
    text = result.content[0].type === "text" ? result.content[0].text : "";
  assert.match(text, /Complete task records: \(no native session file\) \(customType shepard\.task\.v1\)/);
  assert.match(text, /"taskId"\s*:\s*"kept"/);
  assert.match(text, /"status"\s*:\s*"completed"/);
  assert.equal((result.details as { response: string }).response, f.task.response);
});
test("truncated waits retain task-history references and full details", async (t) => {
  const f = await historical(t),
    result = await f.tool("shepard_wait", { taskIds: ["kept"], timeoutMs: 1 }),
    text = result.content[0].type === "text" ? result.content[0].text : "";
  assert.match(text, /Complete task records:.*shepard\.task\.v1/);
  assert.match(text, /shepard_list \/ shepard_inspect/);
  assert.equal((result.structuredContent as { tasks: { response: string }[] }).tasks[0].response, f.task.response);
});
test("truncated catalog output keeps a generic route and full structured content", async (t) => {
  const f = await running(t),
    description = "x".repeat(60000);
  await writeFile(join(f.home, ".pi/agent/shepard/agents/test.json"), JSON.stringify({ ...agent, description }));
  const result = await f.tool("shepard_catalog", {}),
    text = result.content[0].type === "text" ? result.content[0].text : "";
  assert.match(text, /^Shepard result\n/);
  assert.match(text, /Full value: native tool-result details \/ structuredContent/);
  assert.ok(!text.includes(HISTORY_TYPE));
  assert.equal((result.structuredContent as { agents: { description: string }[] }).agents[0].description, description);
});
test("before-agent context includes a hidden native task reminder", async (t) => {
  const f = await historical(t),
    reminders = await f.emit("before_agent_start");
  assert.ok(
    reminders.some((result) => {
      const message = (result as { message?: { content: string; display: boolean } }).message;
      return message?.display === false && message.content.includes("kept");
    }),
  );
});
test("progress uses next-turn notification without waking an idle parent", async (t) => {
  const f = await running(t);
  await f.child.tool("shepard_progress", { message: "progress" });
  assert.deepEqual(f.notifications.at(-1)!.options, {
    triggerTurn: false,
    deliverAs: "nextTurn",
  });
});
const noticeDetail = ({ message }: { message: unknown }) =>
  (message as { details: { taskId: string; status: TaskDetail["status"]; progress?: Progress; question?: Question } })
    .details;
const noticeIds = (f: ReturnType<typeof fakePi>) => f.notifications.map((notice) => noticeDetail(notice).taskId);
function assertNoticeIds(f: ReturnType<typeof fakePi>, expected: string[]) {
  assert.deepEqual(noticeIds(f).sort(), expected.toSorted());
}
const noticeRoute = ({ message }: { message: unknown }) =>
  JSON.parse((message as { content: string }).content.split("\n", 1)[0]) as {
    taskId: string;
    status: TaskDetail["status"];
    questionId?: string;
  };

const followUp = { triggerTurn: true, deliverAs: "followUp" };
async function askWithNotice(f: Awaited<ReturnType<typeof running>>, question: string) {
  const index = f.notifications.length;
  const answer = f.child.tool("shepard_ask", { question });
  void answer.catch(() => {});
  await until(() => f.notifications.length > index);
  const notice = f.notifications[index];
  const { taskId, questionId } = noticeRoute(notice);
  assert.equal(taskId, f.id);
  assert.ok(questionId);
  assert.deepEqual(notice.options, followUp);
  return { answer, notice, taskId, questionId };
}

function recordedWorkflow(manager: SessionManager, taskId: string, onlyCompleted = false) {
  return manager.getBranch().some((entry) => {
    if (entry.type !== "custom" || entry.customType !== HISTORY_TYPE) return false;
    const record = parseRecord(entry.data);
    return (
      record.kind === "workflow" &&
      record.taskId === taskId &&
      (onlyCompleted ? record.status === "completed" : record.status !== "running")
    );
  });
}

for (const read of [true, false])
  test(`four workers: ${read ? "wait consumes the report" : "only the unread report notifies"}`, async (t) => {
    const f = await running(t);
    await f.emit("agent_start");
    const {
      invoked: { taskId },
    } = await invokeWorkflow(
      f,
      "four-workers",
      `
      export const description = 'four workers';
      export const inputSchema = {type:'object'}, outputSchema = {type:'array'};
      export const retainChildren = true;
      export default async ctx => (await Promise.all(['a','b','c','d'].map(prompt =>
        ctx.run(prompt, {agent:'test', prompt})))).map(step => step.response);
    `,
    );
    const waiting = read ? f.tool("shepard_wait", { taskIds: [taskId], timeoutMs: 1000 }) : undefined;
    await until(
      () => [...f.children.values()].filter((child) => child !== f.child && child.messages.length).length === 4,
    );
    if (read) await f.emit("agent_end"); // Completion between continuations, after Pi clears the active signal.
    await Promise.all(
      [...f.children.values()]
        .filter((child) => child !== f.child)
        .map((child) => child.tool("shepard_complete", { response: child.messages[0] })),
    );
    if (waiting) {
      const { reason, tasks } = (await waiting).details as { reason: string; tasks: TaskDetail[] };
      assert.equal(reason, "terminal");
      assert.equal(tasks.length, 5);
      const [report, ...children] = tasks;
      assert.ok(report.kind === "workflow" && report.status === "completed");
      assert.deepEqual(report.result, ["a", "b", "c", "d"]);
      assert.ok(children.every((child) => child.kind === "child" && child.status === "completed"));
    } else {
      await until(() => recordedWorkflow(f.manager, taskId, true));
    }
    assert.deepEqual(noticeIds(f), []);
    if (!read) {
      await f.emit("agent_end"); // An already-pending notice must survive the end of the native run.
      assert.deepEqual(noticeIds(f), []);
    }
    await f.emit("agent_settled");
    assert.deepEqual(noticeIds(f), read ? [] : [taskId]);
    if (!read) assert.deepEqual(f.notifications[0].options, { triggerTurn: true, deliverAs: "followUp" });
    await f.emit("agent_settled");
    assert.deepEqual(noticeIds(f), read ? [] : [taskId]);
  });

for (const duringProbe of [false, true])
  test(`workflow cleanup timeout goes to the operator UI without a model turn (native probe: ${duringProbe})`, async (t) => {
    const f = await running(t);
    const notify = t.mock.method(f.ctx.ui, "notify");
    const herdr = new Herdr(async (args) => {
      assert.deepEqual(args, ["pane", "process-info", "--pane", "owned-pane"]);
      throw Object.assign(new Error("Command failed"), { killed: true, signal: "SIGTERM", code: null });
    });
    const probe = t.mock.method(
      Herdr.prototype,
      "probeShutdown",
      duringProbe ? herdr.probeShutdown.bind(herdr) : async () => assert.fail("Pi has not quit"),
    );
    const close = t.mock.method(Herdr.prototype, "close", async () => assert.fail("shutdown is unconfirmed"));
    await f.emit("agent_start");
    const {
      invoked: { taskId },
    } = await invokeWorkflow(
      f,
      "cleanup-timeout",
      `
    export const description = 'timeout';
    export const inputSchema = true, outputSchema = true;
    export default async ctx => ({ answer: (await ctx.run('review', {agent:'test', prompt:'review'})).response });
  `,
    );
    await until(() => f.children.size === 2);
    const [childId, child] = [...f.children].find(([id]) => id !== f.id)!;
    await until(() => child.messages.length === 1);
    const expired = new AbortController();
    if (!duringProbe) {
      await child.emit("agent_start");
      t.mock.method(AbortSignal, "timeout", () => expired.signal);
    }
    await child.tool("shepard_complete", { response: "accepted" });
    const waited = await f.tool("shepard_wait", { taskIds: [taskId], timeoutMs: 1000 });
    const {
      tasks: [report],
    } = waited.details as { tasks: TaskDetail[] };
    assert.ok(report.kind === "workflow" && report.status === "completed");
    assert.deepEqual(report.result, { answer: "accepted" });
    await until(() => child.shutdownRequests() === 1);
    if (!duringProbe) expired.abort();
    await until(() => notify.mock.callCount() === 1);
    const [message, level] = notify.mock.calls[0].arguments;
    assert.ok(message.includes(childId) && /timed out/.test(message));
    assert.equal(level, "error");
    await f.emit("agent_settled");
    assert.deepEqual(noticeIds(f), []);
    assert.equal(probe.mock.callCount(), duringProbe ? 1 : 0);
    assert.equal(close.mock.callCount(), 0);
    const detail = (await f.tool("shepard_inspect", { taskId: childId })).details as TaskDetail;
    assert.ok(detail.kind === "child" && detail.status === "completed" && detail.resource?.open);
    if (!duringProbe) assert.equal(detail.connection, "connected");
  });

async function gatedNotice(f: Awaited<ReturnType<typeof running>>, name: string) {
  const {
    invoked: { taskId },
    module,
  } = await invokeWorkflow(
    f,
    name,
    `
    export const description = 'gated report';
    export const inputSchema = {type:'object'}, outputSchema = {type:'object'};
    export let finish;
    export default () => new Promise(resolve => { finish = resolve; });
  `,
  );
  return {
    taskId,
    async finish(value: object = {}) {
      module.finish(value);
      await until(() => recordedWorkflow(f.manager, taskId));
    },
  };
}

for (const read of [true, false])
  test(`workflow and child finish during an earlier agent_start handler (read workflow: ${read})`, async (t) => {
    const earlier = holdCall(t);
    const f = await running(t, ({ pi }) => pi.on("agent_start", earlier.wait));
    const workflow = await gatedNotice(f, "starting");
    const starting = f.emit("agent_start");
    assert.ok(earlier.entered() && f.ctx.signal);
    await workflow.finish({ review: "done" });
    await f.child.tool("shepard_complete", { response: "done" });
    assert.deepEqual(noticeIds(f), []);
    earlier.release();
    await starting;
    if (read) {
      const { details } = await f.tool("shepard_inspect", { taskId: workflow.taskId });
      const report = details as TaskDetail;
      assert.ok(report.kind === "workflow" && report.status === "completed");
      assert.deepEqual(report.result, { review: "done" });
    }
    await f.emit("agent_settled");
    assertNoticeIds(f, read ? [f.id] : [workflow.taskId, f.id]);
  });

for (const state of ["idle", "manual compaction"] as const)
  test(`workflow and child notices are immediate during ${state}`, async (t) => {
    const f = await running(t);
    const workflow = await gatedNotice(f, "immediate");
    if (state === "manual compaction") {
      t.mock.method(f.ctx, "isIdle", () => false);
      await f.emit("session_before_compact", { reason: "manual" });
    }
    await workflow.finish();
    assert.deepEqual(noticeIds(f), [workflow.taskId]);
    await f.child.tool("shepard_complete", { response: "done" });
    assertNoticeIds(f, [f.id, workflow.taskId]);
    for (const { options } of f.notifications) assert.deepEqual(options, followUp);
    if (state === "manual compaction") await f.emit("session_compact", { reason: "manual" });
    await f.emit("agent_settled");
    for (const taskId of [f.id, workflow.taskId]) await f.tool("shepard_inspect", { taskId });
    assertNoticeIds(f, [f.id, workflow.taskId]);
  });

async function startNoticeChild(f: Awaited<ReturnType<typeof running>>) {
  const { taskId } = await startChild(f, "another assignment");
  await waitForStatus(f, taskId, "running");
  return { taskId, child: f.children.get(taskId)! };
}

async function waitForStatus(f: Awaited<ReturnType<typeof running>>, taskId: string, status: TaskDetail["status"]) {
  await until(async () => {
    const { details } = await f.tool("shepard_list", {});
    return (details as { tasks: Pick<TaskDetail, "taskId" | "status">[] }).tasks.some(
      (task) => task.taskId === taskId && task.status === status,
    );
  });
}

test("wait and inspect leave no follow-ups when both child outcomes are read", async (t) => {
  const f = await running(t);
  const stopped = await startNoticeChild(f);
  await f.emit("agent_start");
  const waiting = f.tool("shepard_wait", { taskIds: [f.id], timeoutMs: 1000 });
  await f.child.tool("shepard_complete", { response: "done" });
  const {
    reason,
    tasks: [completed],
  } = (await waiting).details as { reason: string; tasks: TaskDetail[] };
  assert.equal(reason, "terminal");
  assert.ok(completed.kind === "child" && completed.status === "completed" && completed.resource?.open);

  await stopped.child.emit("agent_settled", { aborted: true });
  await waitForStatus(f, stopped.taskId, "stopped");
  assert.deepEqual(noticeIds(f), []);
  const { details } = await f.tool("shepard_inspect", { taskId: stopped.taskId });
  const detail = details as TaskDetail;
  assert.ok(detail.kind === "child" && detail.status === "stopped" && detail.resource?.open);
  await f.emit("agent_settled");
  assert.deepEqual(noticeIds(f), []);
});

test("nonterminal reads, cancelled reads, summaries and controls leave child outcomes unread", async (t) => {
  const f = await running(t);
  await writeFile(join(f.home, ".pi/agent/shepard/settings.json"), JSON.stringify({ maxConcurrentChildren: 2 }));
  const other = await startNoticeChild(f);
  await f.emit("agent_start");
  const queued = await startChild(f, "queued");
  const [read, stopped] = await Promise.all([f.tool("shepard_inspect", queued), f.tool("shepard_stop", queued)]);
  assert.equal((read.details as TaskDetail).status, "queued");
  assert.equal((stopped.details as TaskDetail).status, "stopped");

  await f.child.tool("shepard_complete", { response: "done" });
  const runningDetail = await f.tool("shepard_inspect", { taskId: other.taskId });
  assert.equal((runningDetail.details as TaskDetail).status, "running");
  const timeout = await f.tool("shepard_wait", { taskIds: [other.taskId], timeoutMs: 1 });
  assert.equal((timeout.details as { reason: string }).reason, "timeout");
  await f.emit("agent_end");
  await other.child.emit("session_compact_failed", { reason: "manual", errorMessage: "failed" });
  await waitForStatus(f, other.taskId, "failed");
  const cancelled = new AbortController();
  const waiting = f.tool("shepard_wait", { taskIds: [f.id], timeoutMs: 1000 }, cancelled.signal);
  const inspecting = f.tool("shepard_inspect", { taskId: other.taskId }, cancelled.signal);
  cancelled.abort();
  await Promise.all([waiting, inspecting].map((read) => assert.rejects(read, { name: "AbortError" })));
  const control = await f.tool("shepard_stop", { taskId: f.id });
  assert.equal((control.details as TaskDetail).status, "completed");
  assert.deepEqual(noticeIds(f), []);
  await f.emit("agent_settled");
  assert.deepEqual(
    f.notifications
      .map(noticeDetail)
      .map(({ taskId, status }) => [taskId, status])
      .sort(),
    [
      [f.id, "completed"],
      [other.taskId, "failed"],
      [queued.taskId, "stopped"],
    ].sort(),
  );
  for (const { options } of f.notifications) assert.deepEqual(options, followUp);
});

for (const operation of ["inspect", "nonterminal-reads"] as const)
  test(`only returned terminal workflow details suppress a notice: ${operation}`, async (t) => {
    const f = await running(t);
    await f.emit("agent_start");
    const a = await gatedNotice(f, "notice-a");
    const b = await gatedNotice(f, "notice-b");
    const c = await gatedNotice(f, "notice-c");
    if (operation === "nonterminal-reads") {
      const selection = { taskIds: [a.taskId], timeoutMs: 1000 };
      const cancelled = new AbortController();
      const wait = f.tool("shepard_wait", selection, cancelled.signal);
      cancelled.abort();
      await assert.rejects(wait, /cancelled/);
      const timeout = await f.tool("shepard_wait", { ...selection, timeoutMs: 1 });
      assert.equal((timeout.details as { reason: string }).reason, "timeout");
      await f.tool("shepard_inspect", { taskId: a.taskId });
    }
    await a.finish();
    await b.finish({ fail: NaN });
    await f.tool("shepard_stop", { taskId: c.taskId });
    if (operation === "inspect") {
      const { details } = await f.tool("shepard_inspect", { taskId: a.taskId });
      const report = details as TaskDetail;
      assert.ok(report.kind === "workflow" && report.status === "completed" && report.taskId === a.taskId);
    } else {
      const { details } = await f.tool("shepard_inspect", { taskId: f.id });
      assert.equal((details as TaskDetail).status, "running");
    }
    await f.tool("shepard_list", {});
    assert.deepEqual(noticeIds(f), []);
    await f.emit("agent_settled");
    assertNoticeIds(f, operation === "inspect" ? [b.taskId, c.taskId] : [a.taskId, b.taskId, c.taskId]);
  });

test("a question-released wait consumes the returned child and workflow outcomes only", async (t) => {
  const f = await running(t);
  const failed = await startNoticeChild(f);
  const stopped = await startNoticeChild(f);
  await f.emit("agent_start");
  const workflow = await gatedNotice(f, "report");
  const failedWorkflow = await gatedNotice(f, "failed-report");
  const report = { body: "x".repeat(60000) };
  await workflow.finish(report);
  await failedWorkflow.finish({ fail: NaN });

  const question = await askWithNotice(f, "need input");
  const first = await f.tool("shepard_wait", {
    taskIds: [workflow.taskId, failedWorkflow.taskId, f.id],
    timeoutMs: 1000,
  });
  assert.ok(first.content[0].type === "text" && first.content[0].text.includes("[Payload truncated]"));
  const snapshot = first.structuredContent as { reason: string; tasks: TaskDetail[] };
  assert.equal(snapshot.reason, "question");
  assert.deepEqual(
    snapshot.tasks.map((task) => task.status),
    ["completed", "failed", "running"],
  );
  const [completedWorkflow] = snapshot.tasks;
  assert.ok(completedWorkflow.kind === "workflow" && completedWorkflow.status === "completed");
  assert.deepEqual(completedWorkflow.result, report);
  assert.equal(snapshot.tasks[2].questions[0].questionId, question.questionId);

  // The same question still takes precedence after the asking child completes.
  // Do not read the workflow again: only the truncated wait can consume its notice.
  await f.child.tool("shepard_complete", { response: "done" });
  await failed.child.emit("session_compact_failed", { reason: "manual", errorMessage: "failed" });
  await stopped.child.emit("agent_settled", { aborted: true });
  await waitForStatus(f, failed.taskId, "failed");
  await waitForStatus(f, stopped.taskId, "stopped");
  assert.deepEqual(noticeIds(f), [f.id]);

  const taskIds = [f.id, failed.taskId];
  const { details } = await f.tool("shepard_wait", { taskIds, timeoutMs: 1000 });
  const { reason, tasks } = details as { reason: string; tasks: TaskDetail[] };
  assert.equal(reason, "question");
  assert.deepEqual(
    tasks.map((task) => task.taskId),
    taskIds,
  );
  assert.deepEqual(
    tasks.map((task) => task.status),
    ["completed", "failed"],
  );
  const { questionId } = tasks[0].questions[0];
  assert.equal(question.questionId, questionId);
  await f.tool("shepard_reply", { taskId: f.id, questionId, message: "ok" });
  assert.equal(((await question.answer).details as { reply: string }).reply, "ok");
  await f.emit("agent_settled");
  assert.deepEqual(noticeIds(f), [f.id, stopped.taskId]);
  assert.deepEqual(f.notifications[1].options, followUp);
});

test("a cancelled terminal inspect does not build a result or consume the notice", async (t) => {
  const f = await running(t);
  await f.emit("agent_start");
  const workflow = await gatedNotice(f, "cancelled-inspect");
  await workflow.finish({ body: "x".repeat(60000) });
  // A rendered truncated result would read the native session file reference.
  const historyReference = t.mock.method(f.manager, "getSessionFile");
  const cancelled = new AbortController();
  const inspecting = f.tool("shepard_inspect", { taskId: workflow.taskId }, cancelled.signal);
  cancelled.abort();
  await assert.rejects(inspecting, { name: "AbortError" });
  assert.equal(historyReference.mock.callCount(), 0);
  assert.deepEqual(noticeIds(f), []);
  await f.emit("agent_settled");
  assert.deepEqual(noticeIds(f), [workflow.taskId]);
  assert.deepEqual(f.notifications[0].options, followUp);
});

for (const boundary of ["branch", "shutdown", "replacement", "replacement after teardown failure"] as const)
  test(`pending child and workflow notices are not replayed after ${boundary}`, async (t) => {
    const f = await running(t);
    const childOnly = f.manager.getLeafId()!;
    await f.emit("agent_start");
    const workflow = await gatedNotice(f, "pending");
    const other = boundary === "branch" ? await startNoticeChild(f) : undefined;
    await workflow.finish();
    await f.child.tool("shepard_complete", { response: "done" });
    await other?.child.tool("shepard_complete", { response: "on the other branch" });
    assert.deepEqual(noticeIds(f), []);
    const after = f.manager.getLeafId()!;
    if (other) f.manager.branch(childOnly); // Only the first child's reference remains visible.
    if (boundary === "shutdown") await f.emit("session_shutdown", { reason: "quit" });
    if (boundary === "replacement after teardown failure") {
      const dispose = Runtime.prototype.dispose;
      t.mock.method(
        Runtime.prototype,
        "dispose",
        async function (this: Runtime) {
          await dispose.call(this);
          throw new Error("old endpoint disposal failed");
        },
        { times: 1 },
      );
    }
    if (boundary.startsWith("replacement")) await f.emit("session_start");
    if (boundary === "replacement after teardown failure")
      assert.match(f.diagnostics.join("\n"), /teardown.*old endpoint disposal failed/);
    const expected = boundary === "branch" ? [f.id] : [];
    await f.emit("agent_settled");
    assert.deepEqual(noticeIds(f), expected);
    if (boundary === "branch") {
      f.manager.branch(after);
      await f.emit("session_tree");
    }
    if (boundary === "shutdown") await f.emit("session_start");
    await f.emit("agent_settled");
    assert.deepEqual(noticeIds(f), expected);
    for (const taskId of [workflow.taskId, f.id, ...(other ? [other.taskId] : [])])
      assert.equal(((await f.tool("shepard_inspect", { taskId })).details as TaskDetail).status, "completed");
  });

test("oversized progress preserves routing and the next blocking question text", async (t) => {
  const f = await running(t),
    message = "x".repeat(60000);
  await f.child.tool("shepard_progress", { message });
  const notice = f.notifications.at(-1)!.message as {
    content: string;
    details: { progress: { message: string } };
  };
  assert.ok(notice.content.includes(f.id));
  assert.match(notice.content, /running/);
  assert.match(notice.content, /shepard_inspect/);
  assert.ok(notice.content.includes(HISTORY_TYPE));
  assert.ok(Buffer.byteLength(notice.content) < 8192);
  assert.equal(notice.details.progress.message, message);
  // Pi's message details must not alias the runtime's progress record.
  notice.details.progress.message = "changed by the recipient";

  const question = "Which result should I use?";
  const asking = await askWithNotice(f, question);
  const content = (asking.notice.message as { content: string }).content;
  assert.ok(content.includes(question), "the blocking question text must survive progress truncation");
  assert.match(content, /Payload truncated/);
  assert.ok(Buffer.byteLength(content) < 8192);
  assert.deepEqual(noticeRoute(asking.notice), { taskId: f.id, status: "running", questionId: asking.questionId });
  const details = noticeDetail(asking.notice);
  assert.equal(details.question?.questionId, asking.questionId);
  assert.equal(details.question?.question, question);
  assert.equal(details.progress?.message, message);
  await f.tool("shepard_reply", { taskId: asking.taskId, questionId: asking.questionId, message: "reply" });
  await asking.answer;
});
test("oversized questions preserve exact reply routing", async (t) => {
  const f = await running(t),
    question = "x".repeat(60000),
    asking = f.child.tool("shepard_ask", { question });
  void asking.catch(() => {});
  const waiting = await f.tool("shepard_wait", {
    taskIds: [f.id],
    timeoutMs: 1000,
  });
  const questionId = (waiting.details as { tasks: TaskDetail[] }).tasks[0].questions[0].questionId;
  const notice = f.notifications.at(-1)!.message as {
    content: string;
    details: { question: { question: string } };
  };
  assert.ok(notice.content.includes(f.id));
  assert.ok(notice.content.includes(questionId));
  assert.match(notice.content, /shepard_inspect/);
  assert.ok(Buffer.byteLength(notice.content) < 8192);
  assert.equal(notice.details.question.question, question);
  await f.tool("shepard_reply", { taskId: f.id, questionId, message: "reply" });
  await asking;
});
test("large compaction reminders and lists retain task routes and an inspection reference", async (t) => {
  const f = await historical(t);
  for (let i = 0; i < 400; i++)
    f.manager.appendCustomEntry(HISTORY_TYPE, {
      ...f.task,
      taskId: "retained-" + i,
      initialName: "Review retained " + i,
      response: "small",
    });
  await f.emit("session_tree");
  const reminders = await f.emit("before_agent_start");
  const reminder = reminders.find(
    (r) => (r as { message?: { customType: string } }).message?.customType === "shepard.reminder",
  ) as { message: { content: string } };
  const [header, ...payload] = reminder.message.content.split("\n");
  assert.match(header, /^Delegated tasks: 401\. Complete task records:/);
  assert.match(header, /shepard\.task\.v1.*shepard_list.*shepard_inspect/);
  assert.equal(payload.pop(), "[Payload truncated]");
  assert.ok(Buffer.byteLength(payload.join("\n")) <= 4096);
  assert.match(payload[0], /"taskId":"kept"/);
  assert.match(payload[1], /"taskId":"retained-0".*"initialName":"Review retained 0"/);
  const listed = await f.tool("shepard_list", {}),
    text = listed.content[0].type === "text" ? listed.content[0].text : "";
  assert.match(text, /Payload truncated/);
  assert.match(text, /Complete task records:.*shepard\.task\.v1/);
  assert.match(text, /shepard_list \/ shepard_inspect/);
  assert.match(text, /"taskId": "retained-0"[^}]*"initialName": "Review retained 0"/);
  const tasks = (listed.structuredContent as { tasks: TaskSummary[] }).tasks;
  assert.equal(tasks.length, 401);
  const last = tasks.at(-1)!;
  assert.ok(last.kind === "child");
  assert.deepEqual([last.taskId, last.initialName], ["retained-399", "Review retained 399"]);
});
test("pending questions use native follow-up delivery", async (t) => {
  const f = await running(t),
    asking = f.child.tool("shepard_ask", { question: "Question?" });
  const waiting = await f.tool("shepard_wait", {
    taskIds: [f.id],
    timeoutMs: 1000,
  });
  const question = (waiting.details as { tasks: TaskDetail[] }).tasks[0].questions.at(-1)!;
  assert.deepEqual(f.notifications.at(-1)!.options, {
    triggerTurn: true,
    deliverAs: "followUp",
  });
  await f.tool("shepard_reply", {
    taskId: f.id,
    questionId: question.questionId,
    message: "reply",
  });
  await asking;
});
test("inspect consumes only the immutable outcome from a mixed tool batch", async (t) => {
  const f = await running(t);
  const unread = await startNoticeChild(f);
  await f.emit("agent_start");
  assert.equal(f.ctx.isIdle(), false);
  await Promise.all([
    f.child.tool("shepard_complete", { response: "immutable" }),
    f.child.tool("shepard_progress", { message: "mixed batch" }),
  ]);
  assert.deepEqual(
    f.notifications.map(({ options }) => options),
    [{ triggerTurn: false, deliverAs: "nextTurn" }],
  );
  await unread.child.tool("shepard_complete", { response: "unread" });
  const inspected = (await f.tool("shepard_inspect", { taskId: f.id })).details as TaskDetail;
  assert.ok(inspected.kind === "child" && inspected.status === "completed" && inspected.response === "immutable");
  assert.ok(
    f.manager.getBranch().some((entry) => {
      if (entry.type !== "custom" || entry.customType !== HISTORY_TYPE) return false;
      const record = parseRecord(entry.data);
      return (
        record.kind === "child" &&
        record.taskId === f.id &&
        record.status === "completed" &&
        record.response === "immutable"
      );
    }),
  );
  await f.emit("agent_settled");
  // In addition to the earlier progress, only the child we did not inspect gets an outcome handoff.
  assert.deepEqual(noticeIds(f), [f.id, unread.taskId]);
  assert.deepEqual(f.notifications[1].options, followUp);
});

for (const close of ["reply", "cancel"] as const)
  test(`an unread outcome does not advertise a question closed by ${close}`, async (t) => {
    const f = await running(t);
    await f.emit("agent_start");
    const { answer, notice, taskId, questionId } = await askWithNotice(f, "need input");
    assert.equal(noticeRoute(notice).status, "running");
    await f.child.tool("shepard_complete", { response: "done" });
    let other: Awaited<ReturnType<typeof askWithNotice>> | undefined;
    if (close === "reply") {
      await f.tool("shepard_reply", { taskId, questionId, message: "ok" });
      assert.equal(((await answer).details as { reply: string }).reply, "ok");
      other = await askWithNotice(f, "A different follow-up?");
      assert.notEqual(other.questionId, questionId);
    } else {
      await f.tool("shepard_stop", { taskId });
      await assert.rejects(answer, /cancel/i);
    }
    const alreadySent = other ? 2 : 1;
    assert.equal(f.notifications.length, alreadySent);
    await f.emit("agent_settled");
    assert.equal(f.notifications.length, alreadySent + 1);
    const outcome = f.notifications[alreadySent];
    assert.deepEqual(outcome.options, followUp);
    assert.deepEqual(noticeRoute(outcome), { taskId, status: "completed" });
    assert.equal(noticeDetail(outcome).question, undefined);
    if (other) {
      await f.tool("shepard_reply", { taskId, questionId: other.questionId, message: "still answerable" });
      await other.answer;
    }
  });

test("post-task progress and questions do not replace an unread child outcome notice", async (t) => {
  const f = await running(t);
  await f.emit("agent_start");
  const progress = "before completion ".repeat(4000);
  const question = "Which result before completion?";
  await f.child.tool("shepard_progress", { message: progress });
  const before = await askWithNotice(f, question);
  await f.child.tool("shepard_complete", { response: "done" });
  await f.child.tool("shepard_progress", { message: "after completion" });
  assert.equal(f.notifications.length, 3);
  assert.equal(noticeDetail(f.notifications[2]).progress?.postTask, true);
  assert.deepEqual(f.notifications[2].options, { triggerTurn: false, deliverAs: "nextTurn" });
  const after = await askWithNotice(f, "follow up?");
  assert.equal(noticeDetail(after.notice).question?.postTask, true);

  await f.emit("agent_settled");
  assert.equal(f.notifications.length, 5);
  const outcome = f.notifications[4];
  assert.deepEqual(outcome.options, followUp);
  const route = noticeRoute(outcome);
  assert.deepEqual(route, { taskId: f.id, status: "completed", questionId: before.questionId });
  const content = (outcome.message as { content: string }).content;
  assert.ok(content.includes(question), "the pending question must precede truncated progress");
  assert.match(content, /Payload truncated/);
  assert.equal(noticeDetail(outcome).progress?.message, progress);
  assert.deepEqual(noticeDetail(outcome).question, noticeDetail(before.notice).question);
  await f.tool("shepard_reply", { taskId: route.taskId, questionId: route.questionId, message: "first" });
  await f.tool("shepard_reply", { taskId: f.id, questionId: after.questionId, message: "second" });
  await Promise.all([before.answer, after.answer]);
});

test("navigation retains late pane acquisition without appending hidden facts", async (t) => {
  const held = holdCall(t);
  const f = await running(t),
    anchor = f.manager.getLeafId();
  assert.ok(anchor);
  const closed = t.mock.method(Herdr.prototype, "close", async () => {});
  t.mock.method(
    Herdr.prototype,
    "open",
    async (_input: Parameters<Herdr["open"]>[0], owned: Parameters<Herdr["open"]>[1]) => {
      await held.wait();
      owned({ kind: "pane", id: "late-other-branch-pane", open: true });
    },
  );
  const { taskId: id } = await startChild(f, "old branch");
  await until(held.entered);
  f.manager.branch(anchor);
  f.manager.appendCustomEntry("selected-branch", {});
  const before = branchIds(f.manager);
  await f.emit("session_tree");
  assert.equal(
    ((await f.tool("shepard_list", {})).details as { tasks: TaskDetail[] }).tasks.some((task) => task.taskId === id),
    false,
  );
  held.release();
  await until(() => f.diagnostics.some((message) => message.includes("late-other-branch-pane")));
  assert.deepEqual(branchIds(f.manager), before);
  const tasks = ((await f.tool("shepard_list", {})).details as { tasks: TaskDetail[] }).tasks;
  assert.ok(!tasks.some((task) => task.taskId === id));
  assert.ok(
    f.diagnostics.some(
      (message) => message.includes(id) && message.includes("late-other-branch-pane") && message.includes("session"),
    ),
  );
  assert.equal(closed.mock.callCount(), 0);
});
for (const fail of [false, true])
  test(
    "endpoint fault during close preserves unacknowledged interrupt in live state and replay, fail=" + fail,
    async (t) => {
      const server = captureServer(t);
      const held = holdCall(t);
      const f = await running(t);
      const ref = { taskId: f.id };
      t.mock.method(Herdr.prototype, "close", async () => {
        await held.wait();
        if (fail) throw new Error("pane close failed");
      });
      const pending = (await f.tool("shepard_interrupt", ref)).details as TaskDetail;
      assert.ok(pending.kind === "child" && pending.pendingControl === "interrupt");
      assert.equal(pending.activity, "unknown");
      assert.match(pending.diagnostic!, /Pi has not acknowledged.*interrupt/);

      function check(task: TaskDetail) {
        assert.ok(task.kind === "child" && task.status === "stopped" && task.cause === "close");
        assert.equal(task.pendingControl, "interrupt");
        assert.equal(task.activity, "unknown");
        assert.match(task.diagnostic!, /Pi has not acknowledged.*interrupt/);
        if (fail) assert.match(task.diagnostic!, /pane close failed/);
        else assert.doesNotMatch(task.diagnostic!, /injected endpoint fault/);
        assert.deepEqual(task.resource, { kind: "pane", id: "owned-pane", open: fail });
      }
      const closing = f.tool("shepard_close", ref);
      void closing.catch(() => {});
      try {
        await until(held.entered);
        server().emit("error", new Error("injected endpoint fault"));
        const fault = (await f.tool("shepard_inspect", ref)).details as TaskDetail;
        assert.match(fault.diagnostic!, /injected endpoint fault/);
      } finally {
        held.release();
      }
      if (fail) await assert.rejects(closing, /pane close failed/);
      else check((await closing).details as TaskDetail);
      check((await f.tool("shepard_inspect", ref)).details as TaskDetail);
      await f.emit("session_shutdown", { reason: "reload" });
      await f.emit("session_start");
      check((await f.tool("shepard_inspect", ref)).details as TaskDetail);
    },
  );

test("actual shutdown joins a pending native close without publishing into an absent branch", async (t) => {
  const held = holdCall(t);
  const f = await running(t);
  t.mock.method(Herdr.prototype, "close", async () => {
    await held.wait();
  });
  const closing = f.tool("shepard_close", { taskId: f.id });
  void closing.catch(() => {});
  await until(held.entered);
  f.manager.branch(f.anchor);
  f.manager.appendCustomEntry("selected-branch", {});
  const before = branchIds(f.manager);
  await f.emit("session_tree");
  const shutdown = f.emit("session_shutdown", { reason: "reload" });
  assert.equal(await Promise.race([shutdown.then(() => "settled"), delay(10).then(() => "pending")]), "pending");
  held.release();
  await assert.rejects(closing, /absent from the current branch/);
  await shutdown;
  assert.deepEqual(branchIds(f.manager), before);
});

test("parent retirement preserves pending-question history for cold replay without publishing", async (t) => {
  const f = await running(t),
    asking = f.child.tool("shepard_ask", { question: "Consumer retiring" });
  void asking.catch(() => {});
  await f.tool("shepard_wait", { taskIds: [f.id], timeoutMs: 1000 });
  const before = branchIds(f.manager);
  await f.emit("session_shutdown", { reason: "reload" });
  await assert.rejects(asking, /cancelled|disconnected/);
  assert.deepEqual(branchIds(f.manager), before);
  await assert.rejects(f.tool("shepard_inspect", { taskId: f.id }), /has not initialized/);
  await f.emit("session_start");
  const task = (await f.tool("shepard_inspect", { taskId: f.id })).details as TaskDetail;
  assert.equal(task.questions.at(-1)?.state, "cancelled");
  assert.equal(branchIds(f.manager).length, before.length + 1);
  assert.equal(f.children.size, 1);
});

test("dependent tools retain the current initialization cause until a new attempt supersedes it", async (t) => {
  const f = await parent(t),
    anchor = f.manager.appendCustomEntry("valid-anchor", {});
  let previous: Error | undefined;
  for (const taskId of ["first-orphan", "second-orphan"]) {
    f.manager.branch(anchor);
    f.manager.appendCustomEntry(HISTORY_TYPE, {
      taskId,
      parentSessionId: f.manager.getSessionId(),
      kind: "progress",
      progress: { taskId, message: "missing task reference", postTask: false },
    });
    await f.emit("session_shutdown", { reason: "reload" });
    const attempt = f.emit("session_start");
    void attempt.catch(() => {});
    await assert.rejects(f.tool("shepard_list", {}), (error) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /has not initialized/);
      if (previous) assert.ok(!error.message.includes(previous.message));
      return true;
    });
    let failure!: Error;
    await assert.rejects(attempt, (error) => {
      assert.ok(error instanceof Error);
      assert.equal(error.message, "Native Shepard event has no task reference: " + taskId);
      failure = error;
      return true;
    });
    await assert.rejects(f.tool("shepard_list", {}), (error) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /has not initialized/);
      assert.ok(error.message.includes(failure.message));
      assert.equal(error.cause, failure);
      return true;
    });
    previous = failure;
  }
  f.manager.branch(anchor);
  await f.emit("session_shutdown", { reason: "reload" });
  await f.emit("session_start");
  assert.deepEqual((await f.tool("shepard_list", {})).details, { tasks: [] });
});
test("actual leaf authorization holds during an earlier post-tree handler's await gap", async (t) => {
  const held = holdCall(t);
  const f = await running(t, (fake) => fake.pi.on("session_tree", held.wait));
  const waiting = f.tool("shepard_wait", {
    taskIds: [f.id],
    timeoutMs: 1000,
  });
  void waiting.catch(() => {});
  const retained = f.manager.getLeafId();
  assert.ok(retained);
  f.manager.branch(f.anchor);
  f.manager.appendCustomEntry("other-branch", {});
  const before = branchIds(f.manager);
  const notices = f.notifications.length;
  const navigation = f.emit("session_tree");
  await until(held.entered);
  const asking = f.child.tool("shepard_ask", { question: "hidden question" });
  void asking.catch(() => {});
  await f.child.tool("shepard_progress", { message: "hidden progress" });
  await assert.rejects(waiting, /absent from the current branch/);
  await assert.rejects(f.tool("shepard_wait", { taskIds: [f.id], timeoutMs: 1 }), /absent from the current branch/);
  await assert.rejects(
    f.child.tool("shepard_complete", { response: "must not be accepted" }),
    /absent from the current branch/,
  );
  await assert.rejects(
    f.tool("shepard_send", { taskId: f.id, message: "hidden guidance" }),
    /absent from the current branch/,
  );
  assert.deepEqual(branchIds(f.manager), before);
  assert.equal(f.notifications.length, notices);
  assert.deepEqual(await f.emit("before_agent_start"), [undefined]);
  held.release();
  await navigation;
  f.manager.branch(retained);
  await f.emit("session_tree");
  const live = (await f.tool("shepard_inspect", { taskId: f.id })).details as TaskDetail;
  assert.equal(live.status, "running");
  assert.equal(live.questions[0].state, "pending");
  await f.tool("shepard_reply", {
    taskId: f.id,
    questionId: live.questions[0].questionId,
    message: "visible again",
  });
  await asking;
});
test("hidden owned work keeps admission and hidden queued work cannot dispatch", async (t) => {
  const f = await running(t);
  await writeFile(join(f.home, ".pi/agent/shepard/settings.json"), JSON.stringify({ maxConcurrentChildren: 1 }));
  const queued = await startChild(f, "old queued");
  const oldBranch = f.manager.getLeafId();
  assert.ok(oldBranch);
  f.manager.branch(f.anchor);
  const started = await f.tool("shepard_start", { agent: "test", name: "  Other queued  ", prompt: "other queued" });
  const { taskId } = started.details as { taskId: string };
  const other = { taskId };
  const expected = { ...other, initialName: "Other queued" };
  assert.deepEqual(started.details, expected);
  assert.deepEqual(started.structuredContent, expected);
  assert.deepEqual(toolJson(started), expected);
  const otherBranch = f.manager.getLeafId();
  assert.ok(otherBranch);
  assert.equal(((await f.tool("shepard_inspect", other)).details as TaskDetail).status, "queued");
  assert.equal(f.children.size, 1);
  f.manager.branch(oldBranch);
  await f.emit("session_tree");
  await f.child.tool("shepard_complete", { response: "release owned slot" });
  await until(() => f.children.has(queued.taskId));
  const second = f.children.get(queued.taskId)!;
  await until(async () => ((await f.tool("shepard_inspect", queued)).details as TaskDetail).status === "running");
  await second.tool("shepard_complete", { response: "release again" });
  assert.equal(f.children.has(other.taskId), false);
  f.manager.branch(otherBranch);
  await f.emit("session_tree");
  await until(() => f.children.get(other.taskId)?.messages.length === 1);
  assert.deepEqual(f.children.get(other.taskId)!.messages, ["other queued"]);
});
for (const operation of ["reply", "interrupt"] as const)
  test(operation + " continuation retains live knowledge but cannot publish across navigation", async (t) => {
    const f = await running(t);
    const held = holdCall(t);
    const methods: ChildMethods = {
      assign: () => ({}),
      guidance: () => ({}),
      cancelQuestion: () => ({}),
      reply: operation === "reply" ? held.wait : () => ({}),
      abort: operation === "interrupt" ? held.wait : () => ({}),
      shutdown: () => ({}),
    };
    const peer = await connect(f.launch, methods, new AbortController().signal);
    t.after(() => peer.dispose());
    await peer.rpc.ask({ questionId: "exact", question: "deferred" });
    const retained = f.manager.getLeafId();
    assert.ok(retained);
    const pending = f.tool(operation === "reply" ? "shepard_reply" : "shepard_interrupt", {
      taskId: f.id,
      ...(operation === "reply" ? { questionId: "exact", message: "answer" } : {}),
    });
    void pending.catch(() => {});
    await until(held.entered);
    f.manager.branch(f.anchor);
    f.manager.appendCustomEntry("other-branch", {});
    const before = branchIds(f.manager);
    held.release();
    await assert.rejects(pending, /absent from the current branch/);
    assert.deepEqual(branchIds(f.manager), before);
    f.manager.branch(retained);
    await f.emit("session_tree");
    const task = (await f.tool("shepard_inspect", { taskId: f.id })).details as TaskDetail;
    assert.equal(task.questions[0].state, operation === "reply" ? "replied" : "cancelled");
    if (operation === "interrupt")
      assert.ok(task.kind === "child" && task.pendingControl === "interrupt" && task.activity === "unknown");
  });
for (const scenario of ["hidden active", "ready stop", "ready failure"] as const)
  test("workflow control owns " + scenario + " descendants without late assignment", async (t) => {
    const held = holdCall(t);
    const f = await running(t);
    const open = Herdr.prototype.open;
    t.mock.method(Herdr.prototype, "open", async function (this: Herdr, ...args: Parameters<Herdr["open"]>) {
      await open.apply(this, args);
      await held.wait();
    });
    const { invoked, module } = await invokeWorkflow(
      f,
      "control",
      'export const description="control";export const inputSchema={};export const outputSchema={};export let finish;export default ctx=>{void ctx.run("child",{agent:"test",prompt:"only if eligible"});return new Promise(resolve=>finish=resolve);};',
    );
    t.after(() => module.finish?.({}));
    await until(held.entered);
    const parentReference = f.manager
      .getBranch()
      .findLast(
        (entry) =>
          entry.type === "custom" &&
          entry.customType === HISTORY_TYPE &&
          isReference(entry.data) &&
          entry.data.taskId === invoked.taskId,
      );
    assert.ok(parentReference);
    const workflow = (await f.tool("shepard_inspect", invoked)).details as TaskDetail;
    const childId = workflow.children[0],
      native = f.children.get(childId)!;
    const abort = t.mock.method(native.ctx, "abort", async () => {});
    await until(
      async () => "sessionFile" in ((await f.tool("shepard_inspect", { taskId: childId })).details as TaskDetail),
    );
    let asking: Promise<unknown> | undefined;
    if (scenario === "hidden active") {
      held.release();
      await until(() => native.messages.length === 1);
      asking = native.tool("shepard_ask", { question: "hidden owned question" });
      void asking.catch(() => {});
      await until(async () =>
        ((await f.tool("shepard_inspect", { taskId: childId })).details as TaskDetail).questions.some(
          (question) => question.state === "pending",
        ),
      );
    }
    const retained = f.manager.getLeafId();
    assert.ok(retained);
    f.manager.branch(parentReference.id);
    const before = new Set(branchIds(f.manager)),
      notices = f.notifications.length;
    try {
      held.release();
      await native.tool("shepard_progress", { message: "hidden ready fence" });
      if (scenario !== "hidden active") f.manager.branch(retained);
      if (scenario !== "ready failure") await f.tool("shepard_stop", invoked);
      module.finish(scenario === "ready failure" ? { bad: NaN } : {});
      await until(async () => {
        const task = (await f.tool("shepard_inspect", invoked)).details as TaskDetail;
        return task.status === (scenario === "ready failure" ? "failed" : "stopped");
      });
      await native.tool("shepard_progress", { message: "after control fence" });
      if (scenario === "hidden active") {
        assert.equal(abort.mock.callCount(), 1);
        await assert.rejects(asking!, /cancelled/);
        for (const entry of f.manager.getBranch())
          if (!before.has(entry.id) && entry.type === "custom" && entry.customType === HISTORY_TYPE)
            assert.equal(parseRecord(entry.data).taskId, invoked.taskId);
        for (const notice of f.notifications.slice(notices))
          assert.equal((notice.message as { details: { taskId: string } }).details.taskId, invoked.taskId);
        const visible = (await f.tool("shepard_inspect", invoked)).details as TaskDetail;
        assert.deepEqual(visible.children, []);
        const waited = (await f.tool("shepard_wait", { taskIds: [invoked.taskId], timeoutMs: 1 })).details as {
          reason: string;
          tasks: TaskDetail[];
        };
        assert.equal(waited.reason, "terminal");
        assert.deepEqual(
          waited.tasks.map((task) => task.taskId),
          [invoked.taskId],
        );
        assert.deepEqual(waited.tasks[0].children, []);
      } else {
        assert.deepEqual(native.messages, []);
        assert.equal(abort.mock.callCount(), 0);
      }
    } finally {
      f.manager.branch(retained);
    }
    const child = (await f.tool("shepard_inspect", { taskId: childId })).details as TaskDetail;
    if (scenario === "hidden active")
      assert.ok(
        child.kind === "child" &&
          child.status === "running" &&
          child.pendingControl === "stop" &&
          child.activity === "unknown" &&
          child.questions[0].state === "cancelled",
      );
    else assert.ok(child.status === "stopped" && child.cause === "stop");
  });
test("retained workflow references keep the controller and deferred step boundary", async (t) => {
  const f = await running(t);
  const { invoked, module } = await invokeWorkflow(
    f,
    "retained",
    'export const description="retained";export const inputSchema={};export const outputSchema={};export let later,finish;export default ctx=>{later=()=>ctx.run("later",{agent:"test",prompt:"later"});return new Promise(resolve=>{finish=resolve});};',
  );
  const retained = f.manager.getLeafId();
  assert.ok(retained);
  // Older history retains the invocation; navigation must not create coordinator_lost.
  f.manager.appendCustomEntry("later-history", {});
  f.manager.branch(retained);
  await f.emit("session_tree");
  assert.equal(((await f.tool("shepard_inspect", invoked)).details as TaskDetail).status, "running");
  const held = holdCall(t);
  const load = Catalog.prototype.agent;
  t.mock.method(Catalog.prototype, "agent", async function (this: Catalog, name: string) {
    const definition = await load.call(this, name);
    await held.wait();
    return definition;
  });
  const step = module.later();
  void step.catch(() => {});
  await until(held.entered);
  f.manager.branch(f.anchor);
  const before = branchIds(f.manager);
  held.release();
  await assert.rejects(step, /absent from the current branch/);
  assert.equal(f.children.size, 1);
  assert.deepEqual(branchIds(f.manager), before);
  f.manager.branch(retained);
  await f.emit("session_tree");
  module.finish({});
  await until(async () => ((await f.tool("shepard_inspect", invoked)).details as TaskDetail).status === "completed");
  const task = (await f.tool("shepard_inspect", invoked)).details as TaskDetail;
  assert.equal(task.children.length, 0);
  assert.ok(task.kind === "workflow" && task.status === "completed");
  assert.deepEqual(task.result, {});
});
const replayChild = {
  kind: "child",
  taskId: "invalid",
  parentSessionId: "parent",
  status: "running",
  agent: "test",
  model: "p/m",
  cwd: "/project",
  sessionId: "native-child",
};
test("replay validates recorded names without normalizing or filling them in", () => {
  const invalidName = /Invalid Shepard replay record:.*initialName/;
  for (const initialName of ["\uD800", "  Review parser  ", "", null]) {
    assert.throws(() => parseRecord({ ...replayChild, initialName }), invalidName);
  }
  assert.throws(
    () =>
      parseRecord({
        kind: "workflow",
        taskId: "w",
        parentSessionId: "parent",
        name: "test",
        status: "running",
        initialName: "Review tests",
      }),
    invalidName,
  );
  const valid = { ...replayChild, initialName: "Review parser" };
  assert.deepEqual(parseRecord(valid), valid);
  assert.equal(Object.hasOwn(parseRecord(replayChild), "initialName"), false);
});
for (const [name, change] of Object.entries({
  kind: { kind: "other" },
  status: { status: "other" },
  taskId: { taskId: "" },
  parent: { parentSessionId: undefined },
  session: { sessionId: undefined },
  agent: { agent: undefined },
  model: { model: undefined },
  cwd: { cwd: undefined },
  response: { status: "completed" },
  failure: { status: "failed" },
  cause: { status: "stopped", cause: "invented" },
  pane: { paneId: "unpaired" },
  paneOpen: { paneOpen: true },
  legacyPair: { paneId: "legacy", paneOpen: true },
  unknownResource: { resource: { kind: "tab", id: "t7", open: true } },
  incompleteResource: { resource: { kind: "terminal", id: "t7" } },
  mixedResource: { paneId: "legacy", paneOpen: true, resource: { kind: "terminal", id: "t7", open: true } },
  diagnostic: { diagnostic: 42 },
  questionIdentity: {
    questions: [
      {
        taskId: "other",
        questionId: "q",
        question: "?",
        postTask: false,
        state: "pending",
      },
    ],
  },
  progressIdentity: {
    progress: [{ taskId: "other", message: "foreign", postTask: false }],
  },
  question: {
    questions: [
      {
        taskId: "invalid",
        questionId: "q",
        question: "?",
        postTask: false,
        state: "other",
      },
    ],
  },
}))
  test("cold replay rejects malformed Shepard " + name + " records", async (t) => {
    const manager = SessionManager.inMemory(process.cwd());
    manager.appendCustomEntry(HISTORY_TYPE, {
      ...replayChild,
      parentSessionId: manager.getSessionId(),
      ...change,
    });
    await assert.rejects(parent(t, manager), /Invalid Shepard replay record/);
  });
for (const record of [
  { kind: "workflow", taskId: "w", status: "running" },
  { kind: "workflow", taskId: "w", name: "test", status: "running", resource: { kind: "pane", id: "p1", open: true } },
  { kind: "workflow", taskId: "w", name: "test", status: "completed" },
  {
    kind: "progress",
    taskId: "t",
    progress: { taskId: "t", message: "bad boolean", postTask: "yes" },
  },
  {
    kind: "question",
    taskId: "t",
    question: {
      taskId: "other",
      questionId: "q",
      question: "?",
      state: "pending",
      postTask: false,
    },
  },
])
  test("cold replay rejects incompatible " + JSON.stringify(record), async (t) => {
    const manager = SessionManager.inMemory(process.cwd());
    manager.appendCustomEntry(HISTORY_TYPE, {
      ...record,
      parentSessionId: manager.getSessionId(),
    });
    await assert.rejects(parent(t, manager), /Invalid Shepard replay record/);
  });
test("cold workflow replay rejects non-JSON results with the labeled cause", async (t) => {
  const manager = SessionManager.inMemory(process.cwd());
  manager.appendCustomEntry(HISTORY_TYPE, {
    kind: "workflow",
    taskId: "workflow",
    parentSessionId: manager.getSessionId(),
    name: "case",
    status: "completed",
    result: { bad: NaN },
  });
  await assert.rejects(
    parent(t, manager),
    (error) =>
      error instanceof Error &&
      error.message === "Invalid Shepard replay record: result is not JSON-compatible" &&
      error.cause instanceof Error &&
      error.cause.message === "result is not JSON-compatible",
  );
});
for (const shape of ["foreign", "array"] as const)
  test(shape + " current-branch payload cannot authorize a live outcome append", async (t) => {
    const f = await running(t);
    const retained = f.manager.getLeafId();
    assert.ok(retained);
    f.manager.branch(f.anchor);
    const reference = {
      ...replayChild,
      taskId: f.id,
      parentSessionId: shape === "foreign" ? "not-this-parent" : f.manager.getSessionId(),
    };
    f.manager.appendCustomEntry(HISTORY_TYPE, shape === "array" ? Object.assign([], reference) : reference);
    const before = branchIds(f.manager);
    await assert.rejects(
      f.child.tool("shepard_complete", { response: "not accepted" }),
      /absent from the current branch/,
    );
    assert.deepEqual(branchIds(f.manager), before);
    f.manager.branch(retained);
    assert.equal(((await f.tool("shepard_inspect", { taskId: f.id })).details as TaskDetail).status, "running");
  });
test("cold replay ignores unrelated native and extension data", async (t) => {
  const manager = SessionManager.inMemory(process.cwd());
  manager.appendCustomEntry("other-extension", {
    kind: 42,
    status: "not Shepard",
    taskId: false,
  });
  manager.appendMessage({
    role: "user",
    content: "ordinary native message",
    timestamp: Date.now(),
  });
  const f = await parent(t, manager);
  assert.deepEqual((await f.tool("shepard_list", {})).details, { tasks: [] });
});
for (const file of [undefined, "/native/sessions/workspace/parent-session.jsonl"])
  test("instruction directory follows the current native parent reference " + file, async (t) => {
    const f = await running(t);
    t.mock.method(f.manager, "getSessionFile", () => file);
    const directories: string[] = [];
    const open = Herdr.prototype.open;
    t.mock.method(
      Herdr.prototype,
      "open",
      async function (this: Herdr, input: Parameters<Herdr["open"]>[0], owned: Parameters<Herdr["open"]>[1]) {
        directories.push(input.directory);
        await open.call(this, input, owned);
      },
    );
    await startChild(f, "separate user message");
    await until(() => directories.length === 1);
    assert.deepEqual(directories, [
      file ? "/native/sessions/workspace/parent-session" : join(getAgentDir(), "sessions", f.manager.getSessionId()),
    ]);
  });
test("catalog ignores invalid launch settings and missing host identity while launches refresh settings", async (t) => {
  const f = await running(t);
  const settings = join(f.home, ".pi/agent/shepard/settings.json");
  await writeFile(settings, '{"maxConcurrentChildren":0}');
  const identity = t.mock.method(Herdr.prototype, "checkParent", () =>
    assert.fail("catalog must work without a recognized parent host"),
  );
  // The catalog must not consult the adapter, even with no acceptable host.
  const listing = (await f.tool("shepard_catalog", {})).details as {
    agents: { name: string }[];
  };
  assert.deepEqual(
    listing.agents.map((agent) => agent.name),
    ["test"],
  );
  assert.equal(identity.mock.callCount(), 0);
  identity.mock.restore();
  await assert.rejects(startChild(f, "invalid"), /maxConcurrentChildren/);
  await writeFile(settings, '{"maxConcurrentChildren":1}');
  const accepted = await startChild(f, "refreshed");
  assert.equal(((await f.tool("shepard_inspect", accepted)).details as TaskDetail).status, "queued");
});
test("initialized pre-dispatch work remains owned but waits for its reference to become visible", async (t) => {
  const f = await running(t);
  const held = holdCall(t);
  const open = Herdr.prototype.open;
  t.mock.method(Herdr.prototype, "open", async function (this: Herdr, ...args: Parameters<Herdr["open"]>) {
    await open.apply(this, args);
    await held.wait();
  });
  const started = await startChild(f, "deferred assignment");
  await until(held.entered);
  const reference = f.manager.getLeafId();
  assert.ok(reference);
  const native = f.children.get(started.taskId)!;
  f.manager.branch(f.anchor);
  const before = branchIds(f.manager);
  held.release();
  await delay(10);
  assert.deepEqual(native.messages, []);
  assert.deepEqual(branchIds(f.manager), before);
  f.manager.branch(reference);
  await f.emit("session_tree");
  await until(() => native.messages.length === 1);
  assert.deepEqual(native.messages, ["deferred assignment"]);
});
test("historical references do not manufacture execution and recovered close owns only its native operation", async (t) => {
  const held = holdCall(t);
  const manager = SessionManager.inMemory(process.cwd());
  const anchor = manager.appendCustomEntry("anchor", {});
  const parentSessionId = manager.getSessionId();
  const workflowReference = manager.appendCustomEntry(HISTORY_TYPE, {
    kind: "workflow",
    taskId: "historical-workflow",
    parentSessionId,
    name: "missing-code",
    status: "running",
  });
  manager.appendCustomEntry(HISTORY_TYPE, {
    ...replayChild,
    parentSessionId,
    taskId: "historical-child",
    parentTaskId: "historical-workflow",
    resource: { kind: "pane", id: "historical-pane", open: true },
  });
  manager.appendCustomEntry(HISTORY_TYPE, {
    kind: "progress",
    taskId: "historical-child",
    parentSessionId,
    progress: {
      taskId: "historical-child",
      message: "recorded once",
      postTask: false,
    },
  });
  for (const outcome of [{ state: "replied", reply: "recorded answer" }, { state: "cancelled" }])
    manager.appendCustomEntry(HISTORY_TYPE, {
      kind: "question",
      taskId: "historical-child",
      parentSessionId,
      question: {
        taskId: "historical-child",
        questionId: outcome.state,
        question: "recorded question",
        postTask: false,
        ...outcome,
      },
    });
  const historical = manager.getLeafId();
  assert.ok(historical);
  manager.branch(anchor);
  const f = await parent(t, manager);
  const launch = t.mock.method(Herdr.prototype, "checkParent", () => {
    throw new Error("must not relaunch");
  });
  manager.branch(historical);
  await f.emit("session_tree");
  const workflow = (await f.tool("shepard_inspect", { taskId: "historical-workflow" })).details as TaskDetail;
  assert.equal(workflow.status, "running");
  assert.deepEqual(workflow.children, ["historical-child"]);
  t.mock.method(Herdr.prototype, "close", async (resource: Parameters<Herdr["close"]>[0], taskId: string) => {
    assert.deepEqual(resource, { kind: "pane", id: "historical-pane", open: true });
    assert.equal(taskId, "historical-child");
    await held.wait();
  });
  const beforeClose = branchIds(manager);
  const closing = f.tool("shepard_close", { taskId: "historical-child" });
  void closing.catch(() => {});
  await until(held.entered);
  // Only the stopped state is new; replay must not duplicate either settled question.
  assert.equal(branchIds(manager).length, beforeClose.length + 1);
  const child = (await f.tool("shepard_inspect", { taskId: "historical-child" })).details as TaskDetail;
  assert.deepEqual(
    child.questions.map((question) => question.state),
    ["replied", "cancelled"],
  );
  assert.equal(
    manager
      .getBranch()
      .filter(
        (entry) =>
          entry.type === "custom" &&
          entry.customType === HISTORY_TYPE &&
          (entry.data as { kind: string }).kind === "progress",
      ).length,
    1,
  );
  const closingLeaf = manager.getLeafId();
  assert.ok(closingLeaf);
  manager.branch(workflowReference);
  try {
    const waited = (
      await f.tool("shepard_wait", {
        taskIds: ["historical-workflow"],
        timeoutMs: 1,
      })
    ).details as { reason: string; tasks: TaskDetail[] };
    assert.equal(waited.reason, "timeout");
    assert.deepEqual(
      waited.tasks.map((task) => task.taskId),
      ["historical-workflow"],
    );
    assert.deepEqual(waited.tasks[0].children, []);
    assert.deepEqual(
      ((await f.tool("shepard_inspect", { taskId: "historical-workflow" })).details as TaskDetail).children,
      [],
    );
    await assert.rejects(f.tool("shepard_inspect", { taskId: "historical-child" }), /absent from the current branch/);
    await assert.rejects(f.tool("shepard_stop", { taskId: "historical-child" }), /absent from the current branch/);
  } finally {
    manager.branch(closingLeaf);
  }
  const shutdown = f.emit("session_shutdown", { reason: "reload" });
  assert.equal(await Promise.race([shutdown.then(() => "settled"), delay(10).then(() => "pending")]), "pending");
  held.release();
  await assert.rejects(closing, /retired during close/);
  await shutdown;
  assert.equal(manager.getLeafId(), closingLeaf);
  assert.equal(launch.mock.callCount(), 0);
});
test("a hidden workflow result cannot be accepted without required outcome recording", async (t) => {
  const f = await running(t);
  await f.emit("agent_start");
  const { invoked, module } = await invokeWorkflow(
    f,
    "hidden-result",
    'export const description="hidden";export const inputSchema={};export const outputSchema={};export let finish;export default ()=>new Promise(resolve=>{finish=resolve});',
  );
  const retained = f.manager.getLeafId();
  assert.ok(retained);
  f.manager.branch(f.anchor);
  const before = branchIds(f.manager);
  module.finish({ valid: "but not recordable here" });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(branchIds(f.manager), before);
  f.manager.branch(retained);
  await f.emit("agent_settled");
  assert.deepEqual(noticeIds(f), []);
  const task = (await f.tool("shepard_inspect", invoked)).details as TaskDetail;
  assert.ok(task.status === "failed" && /absent/.test(task.error));
  assert.equal("result" in task, false);
});
test("closing during snapshot inventory does not report its late rejection as native failure", async (t) => {
  const f = await running(t),
    held = holdCall(t);
  await writeFile(
    join(f.home, ".pi/agent/shepard/agents/test.json"),
    JSON.stringify({ ...agent, disabledExtensions: ["missing"] }),
  );
  const command = t.mock.fn(async () => assert.fail("unexpected native command"));
  let signal: AbortSignal | undefined;
  const herdr = new Herdr(
    command,
    { env: "1", pane: "parent", workspace: "w" },
    undefined,
    async (_cwd, launchSignal) => {
      signal = launchSignal;
      await held.wait();
      throw new Error("late inventory failure");
    },
  );
  t.mock.method(Herdr.prototype, "open", openNative.bind(herdr));
  const child = await startChild(f, "must not dispatch");
  await until(held.entered);
  const closing = f.tool("shepard_close", child);
  await until(() => signal?.aborted === true);
  held.release();
  await closing;
  const outcome = (await f.tool("shepard_inspect", child)).details as TaskDetail;
  assert.ok(outcome.status === "stopped" && outcome.cause === "close");
  assert.equal(command.mock.callCount(), 0);
  assert.deepEqual(f.diagnostics, []);
});

for (const busy of [true, false])
  test(
    "real close joins cancelled native start and preserves " + (busy ? "busy cancellation" : "non-busy diagnostics"),
    async (t) => {
      const f = await running(t),
        held = holdCall(t),
        commands: string[][] = [],
        failure = busyError({
          message: busy ? "native busy" : "native late failure",
          stderr: JSON.stringify({ error: { code: busy ? "agent_pane_busy" : "pane_not_found" } }),
        });
      let signal: AbortSignal | undefined;
      const herdr = new Herdr(
        async (args) => {
          commands.push(args);
          if (args[0] === "tab") return { result: { root_pane: { pane_id: "cancelled-start-pane" } } };
          await held.wait();
          throw failure;
        },
        { env: "1", pane: "parent-pane", workspace: "parent-workspace" },
      );
      t.mock.method(
        Herdr.prototype,
        "open",
        (input: Parameters<Herdr["open"]>[0], owned: Parameters<Herdr["open"]>[1]) => {
          signal = input.signal;
          return openNative.call(herdr, input, owned);
        },
      );
      const close = t.mock.method(Herdr.prototype, "close", async () => {});
      const started = await startChild(f, "must not dispatch");
      await until(held.entered);
      let settled = false;
      const closing = f.tool("shepard_close", started).then(() => {
        settled = true;
      });
      await until(() => signal?.aborted === true);
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.equal(settled, false);
      const before = (await f.tool("shepard_inspect", started)).details as TaskDetail;
      assert.ok(before.status === "stopped" && before.cause === "close");
      held.release();
      await closing;
      const after = (await f.tool("shepard_inspect", started)).details as TaskDetail;
      assert.ok(after.kind === "child" && after.status === "stopped" && after.cause === "close");
      assert.deepEqual(after.resource, { kind: "pane", id: "cancelled-start-pane", open: false });
      assert.equal(commands.length, 2, "one tab and one start, no retry after cancellation");
      assert.deepEqual(
        close.mock.calls.map((call) => call.arguments),
        [[{ kind: "pane", id: "cancelled-start-pane", open: true }, started.taskId]],
      );
      const diagnostics = f.diagnostics.filter(
        (message) => message.includes(started.taskId) && message.includes("native startup failed"),
      );
      assert.equal(diagnostics.length, busy ? 0 : 1);
      if (!busy) {
        assert.match(diagnostics[0], /native late failure/);
        assert.ok(diagnostics[0].includes(after.sessionId));
        assert.match(diagnostics[0], /cancelled-start-pane/);
      }
      assert.equal(f.children.size, 1, "no child session or assignment was created by the rejected start");
    },
  );
for (const reason of ["reload", "quit"])
  test("real parent " + reason + " joins late acquisition and retains diagnostics without recording", async (t) => {
    const f = await running(t);
    const held = holdCall(t);
    const commands: string[][] = [];
    const herdr = new Herdr(
      async (args) => {
        commands.push(args);
        await held.wait();
        return { result: { root_pane: { pane_id: "late-shutdown-pane" } } };
      },
      { env: "1", pane: "parent-pane", workspace: "parent-workspace" },
    );
    t.mock.method(Herdr.prototype, "open", openNative.bind(herdr));
    const close = t.mock.method(Herdr.prototype, "close", async () => {});
    const started = await startChild(f, "never dispatched");
    await until(held.entered);
    const before = branchIds(f.manager);
    const shutdown = f.emit("session_shutdown", { reason });
    assert.equal(await Promise.race([shutdown.then(() => "settled"), delay(10).then(() => "pending")]), "pending");
    held.release();
    await shutdown;
    assert.deepEqual(
      commands.map((args) => args.slice(0, 2)),
      [["tab", "create"]],
    );
    assert.equal(f.children.size, 1);
    assert.ok([...f.children.values()].every((child) => !child.messages.includes("never dispatched")));
    assert.deepEqual(branchIds(f.manager), before);
    assert.ok(
      f.diagnostics.some(
        (message) =>
          message.includes(started.taskId) && message.includes("late-shutdown-pane") && message.includes("session"),
      ),
    );
    assert.equal(close.mock.callCount(), 0);
    if (reason === "reload") {
      await f.emit("session_start");
      assert.equal(f.children.size, 1);
      const task = (await f.tool("shepard_inspect", started)).details as TaskDetail;
      assert.ok(task.kind === "child" && task.status === "starting" && task.connection === "disconnected");
    }
  });
