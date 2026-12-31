import test from "node:test";
import assert from "node:assert/strict";
import fs, { stat } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { setTimeout as delay } from "node:timers/promises";
import { createConnection, Server } from "node:net";
import { once } from "node:events";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { parseArgs } from "@earendil-works/pi-coding-agent";

import { connect, type ChildMethods, type ParentMethods } from "../src/bridge.ts";
import { childExtension } from "../src/child.ts";
import { Herdr, type NativeAdapter } from "../src/herdr.ts";
import { terminal, errorText, parseSessionName, type TaskDetail, type TaskRecord } from "../src/types.ts";
import {
  agent,
  shepardEntry,
  busyError,
  deferred,
  failOnceClose,
  fakePermissions,
  fakePi,
  holdStartupReturn,
  until,
  captureServer,
  mockPiPath,
  testEnv,
} from "./harness.ts";
import { fixture, assertCompleted } from "./runtime-fixture.ts";

const malformedNames = ["\uD800", "\uDC00"];
const unicodeName = "Review \u{1F9EA} \uFFFD";

test("session names reject unsafe values before trimming", () => {
  for (const invalid of [null, 42, "   ", "\nname", "name\t", "a\u001bb", "a\u2028b", "  --offline", ...malformedNames])
    assert.throws(() => parseSessionName(invalid), /name/, JSON.stringify(invalid));
  assert.equal(parseSessionName("  Check parser tests  "), "Check parser tests");
  assert.equal(parseSessionName(unicodeName), unicodeName);
});

test("direct launch rejects missing, blank and malformed names but preserves valid Unicode", async (t) => {
  const f = await fixture(t);
  const open = t.mock.method(f.panes, "open");
  for (const invalid of [undefined, "   ", ...malformedNames])
    await assert.rejects(f.runtime.start("test", "assignment", invalid), /name/);
  assert.equal(f.history.length, 0);
  assert.equal(open.mock.callCount(), 0);

  const { taskId } = await f.runtime.start("test", "assignment", unicodeName);
  await f.running(taskId);
  assert.equal(open.mock.calls[0].arguments[0].name, unicodeName);
  const accepted = f.history[0];
  assert.ok(accepted.kind === "child" && accepted.status === "queued");
  assert.equal(accepted.initialName, unicodeName);
});

for (const field of ["model", "cwd"])
  test("parent rejects changed ready " + field, async (t) => {
    const f = await fixture(t, { permissionDelay: true }),
      id = await f.start("never");
    await until(() => f.releasePermission.has(id));
    const child = f.children.get(id)!;
    Object.assign(child.ctx, field === "model" ? { model: { provider: "wrong", id: "model" } } : { cwd: "/wrong-cwd" });
    f.releasePermission.get(id)!();
    const task = await f.settled(id);
    assert.ok(task.status === "failed");
    assert.match(task.error, /Native execution identity differs from configured launch/);
    assert.deepEqual(child.messages, []);
  });
test("retrying interrupt after reconnect clears the old failure without confirming cancellation", async (t) => {
  const f = await fixture(t);
  const { id, child: original } = await f.running();
  await original.emit("session_shutdown", { reason: "reload" });
  await until(() => {
    const task = f.runtime.get(id);
    return task.kind === "child" && task.connection === "disconnected";
  });
  const failed = await f.runtime.control(id, "interrupt");
  assert.match(failed.diagnostic!, /No usable child connection/);
  assert.equal(original.abortRequests(), 0);

  const binding = f.bindings.get(id)!;
  const child = fakePi(binding);
  childExtension(child.pi, binding, async () => f.permissions.get(id)!.provider);
  f.children.set(id, child);
  await child.emit("session_start");
  await until(() => {
    const task = f.runtime.get(id);
    return task.kind === "child" && task.connection === "connected";
  });
  const task = await f.runtime.control(id, "interrupt");
  assert.equal(child.abortRequests(), 1);
  assert.equal(child.ctx.isIdle(), true);
  assert.ok(task.kind === "child" && task.pendingControl === "interrupt");
  assert.equal(task.status, "running");
  assert.equal(task.activity, "unknown");
  await child.idle();
  await child.tool("shepard_progress", { message: "still unconfirmed" });
  for (const after of [f.runtime.get(id), f.restore().get(id)]) {
    assert.ok(after.kind === "child" && after.pendingControl === "interrupt");
    assert.equal(after.activity, "unknown");
    assert.equal(after.status, "running");
    assert.match(after.diagnostic!, /Pi has not acknowledged.*interrupt/);
    assert.doesNotMatch(after.diagnostic!, /No usable child connection/);
  }
});
test("interrupt controls a retained completed session without replacing its outcome", async (t) => {
  const f = await fixture(t),
    { id, child } = await f.running();
  await f.complete(id, "original response");
  await child.emit("agent_start");
  await until(() => f.runtime.get(id).activity === "working");
  const pending = await f.runtime.control(id, "interrupt");
  assert.equal(child.abortRequests(), 1);
  assert.ok(pending.kind === "child" && pending.pendingControl === "interrupt");
  assert.equal(pending.activity, "unknown");
  assertCompleted(f.runtime, id, "original response");
  await child.emit("agent_settled", { aborted: true });
  await until(() => f.runtime.get(id).activity === "idle");
  const observed = f.runtime.get(id);
  assert.ok(!("pendingControl" in observed));
  assert.equal(observed.diagnostic, undefined);
  assertCompleted(f.runtime, id, "original response");
  assert.deepEqual(f.closed, []);
});
test("completion preserves unconfirmed control until a late observed abort", async (t) => {
  const f = await fixture(t),
    { id, child } = await f.running();
  await child.emit("agent_start");
  await f.runtime.control(id, "interrupt");
  await f.complete(id, "racing response");
  const pending = f.runtime.get(id);
  assert.ok(pending.kind === "child" && pending.pendingControl === "interrupt");
  assert.equal(pending.activity, "unknown");
  assert.match(pending.diagnostic ?? "", /Pi has not acknowledged/);
  assertCompleted(f.runtime, id, "racing response");
  await child.emit("agent_settled", { aborted: true });
  await until(() => f.runtime.get(id).activity === "idle");
  const observed = f.runtime.get(id);
  assert.ok(!("pendingControl" in observed));
  assert.equal(observed.diagnostic, undefined);
  assertCompleted(f.runtime, id, "racing response");
  assert.deepEqual(f.closed, []);
});
test("late questions cannot override unknown activity during unconfirmed control", async (t) => {
  const f = await fixture(t),
    { id, child } = await f.running();
  await f.runtime.control(id, "interrupt");
  const answer = child.tool("shepard_ask", { question: "late native work" });
  void answer.catch(() => {});
  await assert.rejects(answer, /cancelled during pending native control/);
  const task = f.runtime.get(id);
  assert.ok(task.kind === "child" && task.pendingControl === "interrupt");
  assert.equal(task.status, "running");
  assert.equal(task.activity, "unknown");
  assert.deepEqual(task.questions, []);
});
test("server lifetime failure records disconnected uncertainty and its diagnostic", async (t) => {
  const server = captureServer(t),
    f = await fixture(t),
    { id } = await f.running();
  server().emit("error", new Error("runtime server fault"));
  await until(() => {
    const task = f.runtime.get(id);
    return task.kind === "child" && task.connection === "disconnected";
  });
  const task = f.runtime.get(id);
  assert.equal(task.status, "running");
  assert.equal(task.activity, "unknown");
  assert.match(task.diagnostic ?? "", /Shepard endpoint server error: runtime server fault/);
  assert.deepEqual(f.closed, []);
});
test("replies resolve exactly one pending question", async (t) => {
  const f = await fixture(t),
    { id, child } = await f.running(),
    asking = child.tool("shepard_ask", { question: "Which?" });
  const wait = await f.runtime.wait([id], 1000);
  assert.equal(wait.reason, "question");
  const question = wait.tasks[0].questions.at(-1)!;
  await assert.rejects(f.runtime.reply(id, "wrong", "no"), /Stale/);
  await f.runtime.reply(id, question.questionId, "Yes");
  assert.equal(((await asking).details as { reply: string }).reply, "Yes");
  await assert.rejects(f.runtime.reply(id, question.questionId, "again"), /Stale/);
  await f.runtime.send(id, "guidance");
  assert.equal(child.messages.at(-1), "guidance");
});
test("completed outcomes remain immutable while the TUI stays usable", async (t) => {
  const f = await fixture(t),
    { id, child } = await f.running();
  assert.equal((await f.complete(id, "original response")).terminate, true);
  assert.equal(f.runtime.get(id).status, "completed");
  assert.equal(f.runtime["live"].has(id), true);
  assert.equal(f.closed.length, 0);
  await assert.rejects(child.tool("shepard_complete", { response: "replacement" }), /immutable/);
  assert.equal(
    ((await child.tool("shepard_progress", { message: "post-task" })).details as { postTask: boolean }).postTask,
    true,
  );
  const postAsk = child.tool("shepard_ask", { question: "Follow-up?" });
  await until(() => f.runtime.get(id).questions.some((q) => q.postTask && q.state === "pending"));
  const question = (await f.runtime.wait([id], 1000)).tasks[0].questions.at(-1)!;
  assert.equal(question.postTask, true);
  await f.runtime.reply(id, question.questionId, "Continue");
  await postAsk;
  assertCompleted(f.runtime, id, "original response");
  const closed = await f.runtime.control(id, "close");
  assert.ok(closed.kind === "child");
  assert.deepEqual(closed.resource, { kind: "pane", id: "pane-" + id, open: false });
  assert.equal(closed.connection, "disconnected");
  assert.equal(f.runtime["live"].has(id), false);
  const inspected = f.runtime.get(id),
    summary = f.runtime.summaries().find((task) => task.taskId === id),
    waited = (await f.runtime.wait([id], 1)).tasks[0];
  assert.ok(inspected.kind === "child" && inspected.connection === "disconnected");
  assert.ok(summary?.kind === "child" && summary.connection === "disconnected");
  assert.ok(waited.kind === "child" && waited.connection === "disconnected");
  assert.throws(() => f.runtime.connection(id));
  assert.match(closed.diagnostic ?? "", /^Owned pane closed;/);
  const replayed = f.restore().get(id);
  assert.ok(replayed.kind === "child");
  assert.deepEqual(replayed.resource, closed.resource);
  assert.equal(f.runtime.get(id).status, "completed");
  assert.equal(f.closed.length, 1);
});
for (const caller of [{}, { env: "1", pane: "parent:p1" }])
  test("invalid parent is reported before bridge allocation: " + JSON.stringify(caller), async (t) => {
    const f = await fixture(t);
    const command = t.mock.fn(async () => ({}));
    const herdr = new Herdr(command, caller);
    t.mock.method(f.panes, "checkParent", herdr.checkParent.bind(herdr));
    const open = t.mock.method(f.panes, "open", herdr.open.bind(herdr));
    const allocate = t.mock.method(fs, "mkdtemp", async () => {
      throw new Error("bridge directory unavailable");
    });
    syncBuiltinESMExports();
    try {
      const id = await f.start("never"),
        task = await f.settled(id);
      assert.ok(task.kind === "child" && task.status === "failed");
      assert.match(task.error, /HC_TERMINAL_ID.*HERDR_WORKSPACE_ID/);
      assert.equal(allocate.mock.callCount(), 0);
      assert.equal(open.mock.callCount(), 0);
      assert.equal(command.mock.callCount(), 0);
    } finally {
      allocate.mock.restore();
      syncBuiltinESMExports();
    }
  });
test("startup failure before acquiring a pane releases the endpoint directory", async (t) => {
  const f = await fixture(t);
  let directory = "";
  t.mock.method(f.panes, "open", async (input: Parameters<NativeAdapter["open"]>[0]) => {
    directory = dirname(input.binding.endpoint);
    assert.ok((await stat(directory)).isDirectory());
    throw new Error("Herdr refused before pane acquisition");
  });
  const id = await f.start("never"),
    task = await f.settled(id);
  assert.equal(task.status, "failed");
  assert.ok(!("resource" in task));
  assert.notEqual(directory, "");
  await assert.rejects(stat(directory), { code: "ENOENT" });
  assert.equal(f.runtime["live"].has(id), true);
  assert.deepEqual(f.closed, []);
});
test("startup failure is not replaced by a simultaneous cleanup failure", async (t) => {
  const server = captureServer(t),
    nativeClose = Server.prototype.close;
  const f = await fixture(t);
  t.mock.method(f.panes, "open", async () => {
    throw new Error("causal startup failure");
  });
  failOnceClose(t, "secondary cleanup failure");
  const id = await f.start("never"),
    task = await f.settled(id);
  assert.ok(task.status === "failed");
  assert.equal(task.error, "causal startup failure");
  assert.deepEqual(f.diagnostics, ["Shepard endpoint cleanup failed for task " + id + ": secondary cleanup failure"]);
  const disposal = f.runtime.dispose();
  try {
    await assert.rejects(disposal, /secondary cleanup failure/);
  } finally {
    t.mock.method(f.runtime, "dispose", () => disposal.catch(() => {}));
    await new Promise<void>((resolve) => nativeClose.call(server(), () => resolve()));
  }
});
test("failed initialization retains known execution references", async (t) => {
  const f = await fixture(t, { fail: true }),
    id = await f.start("never"),
    task = await f.settled(id);
  assert.equal(task.status, "failed");
  assert.ok(task.kind === "child" && task.resource?.kind === "pane" && task.sessionId);
  assert.equal(f.children.size, 0);
});
test("stop before startup never dispatches an assignment", async (t) => {
  const f = await fixture(t, { delay: true }),
    id = await f.start("never");
  await until(() => f.children.has(id));
  await f.runtime.control(id, "stop");
  const child = f.children.get(id)!;
  const subscribed = t.mock.method(f.permissions.get(id)!.service, "subscribeDelegatedWaits");
  await child.emit("session_start");
  await until(() => subscribed.mock.callCount() === 1);
  assert.deepEqual(child.messages, []);
  assert.equal(f.runtime.get(id).status, "stopped");
  await f.runtime.dispose();
  assert.deepEqual(f.diagnostics, []);
});
test("admission counts idle tasks and never launches a cancelled queue entry", async (t) => {
  const f = await fixture(t, { limit: 1 }),
    { id, child } = await f.running();
  const open = t.mock.method(f.panes, "open");
  await child.idle();
  const queued = await f.start("queued");
  const { taskId: next } = await f.runtime.start("test", "next assignment", "  Check parser tests  ");
  assert.equal(f.runtime.get(queued).status, "queued");
  assert.equal(f.runtime.get(next).status, "queued");
  assert.equal(open.mock.callCount(), 0);
  await f.runtime.control(queued, "stop");
  await f.complete(id);
  await f.running(next);
  assert.deepEqual(
    open.mock.calls.map(({ arguments: [input] }) => [input.binding.taskId, input.name]),
    [[next, "Check parser tests"]],
  );
  assert.equal(f.children.size, 2);
  assert.equal(f.runtime.get(queued).status, "stopped");
});

test("concurrent direct and workflow children can share a session name but not identity", async (t) => {
  const f = await fixture(t);
  const open = t.mock.method(f.panes, "open");
  const { taskId: direct } = await f.runtime.start("test", "direct assignment", "  Check parser tests  ");
  const { id: workflow } = await f.workflow(`
    export default async ctx => ctx.run("one", {
      agent: "test", prompt: "workflow assignment", name: "  Check parser tests  "
    });
  `);
  await until(() => f.runtime.get(workflow).children.length === 1);
  const [nested] = f.runtime.get(workflow).children;
  const [{ child: directPi }, { child: nestedPi }] = await Promise.all([f.running(direct), f.running(nested)]);
  const names = new Map(open.mock.calls.map(({ arguments: [input] }) => [input.binding.taskId, input.name]));
  assert.notEqual(direct, nested);
  assert.equal(names.size, 2);
  assert.equal(names.get(direct), "Check parser tests");
  assert.equal(names.get(nested), "Check parser tests");
  assert.notEqual(f.bindings.get(direct)!.sessionId, f.bindings.get(nested)!.sessionId);
  await f.runtime.control(direct, "interrupt");
  assert.equal(directPi.abortRequests(), 1);
  assert.equal(nestedPi.abortRequests(), 0);
  await directPi.emit("agent_settled", { aborted: true });
  const stopped = await f.settled(direct);
  assert.ok(stopped.status === "stopped" && stopped.cause === "interrupt");
  await f.complete(nested, "workflow response");
  const result = await f.settled(workflow);
  assert.ok(result.kind === "workflow" && result.status === "completed");
  assert.deepEqual(result.result, { taskId: nested, status: "completed", response: "workflow response" });

  const recovered = f.restore(structuredClone(f.history));
  const childStates = f.history.filter((entry) => entry.kind === "child");
  for (const taskId of [direct, nested]) {
    const states = childStates.filter((entry) => entry.taskId === taskId);
    assert.equal(states[0].status, "queued");
    assert.equal(states.at(-1)?.status, taskId === direct ? "stopped" : "completed");
    for (const state of states) assert.equal(state.initialName, names.get(taskId));
    const detail = recovered.get(taskId);
    assert.ok(detail.kind === "child");
    assert.deepEqual([detail.taskId, detail.initialName], [taskId, names.get(taskId)]);
  }
});
test("close relinquishes a queued child without creating a pane", async (t) => {
  const f = await fixture(t, { limit: 1 }),
    { id } = await f.running();
  const queued = await f.start("never");
  assert.equal(f.runtime.get(queued).status, "queued");
  const task = await f.runtime.control(queued, "close");
  assert.ok(task.kind === "child" && task.status === "stopped" && task.cause === "close");
  for (const field of ["resource", "diagnostic"]) assert.equal(field in task, false, field);
  await f.complete(id);
  assert.equal(f.children.size, 1);
  assert.deepEqual(f.closed, []);
});
test("interrupt releases a blocking question without changing another outcome", async (t) => {
  const f = await fixture(t, { limit: 1 }),
    first = await f.running();
  await f.complete(first.id);
  const { id, child } = await f.running(),
    ask = child.tool("shepard_ask", { question: "block" });
  void ask.catch(() => {});
  await f.runtime.wait([id], 1000);
  const interrupting = f.runtime.control(id, "interrupt");
  await until(() => child.abortRequests() === 1);
  await child.emit("agent_settled", { aborted: true });
  await interrupting;
  await until(() => terminal(f.runtime.get(id)));
  await assert.rejects(ask, /abort|cancel/i);
  const task = f.runtime.get(id);
  assert.ok(task.status === "stopped" && task.cause === "interrupt");
  assert.equal(f.closed.length, 0);
  await assert.rejects(child.tool("shepard_complete", { response: "late" }), /immutable/);
  assert.equal(f.runtime.get(first.id).status, "completed");
});
test("native recording failure is not acknowledged as creation or completion", async (t) => {
  const f = await fixture(t),
    { id, child } = await f.running();
  f.failRecording(true);
  await assert.rejects(f.start("not accepted"), /append failed/);
  await assert.rejects(f.workflow("export default () => ({})"), /append failed/);
  assert.deepEqual(
    f.runtime.summaries().map((task) => task.taskId),
    [id],
  );
  assert.equal(f.bindings.size, 1);
  await assert.rejects(child.tool("shepard_complete", { response: "not recorded" }), /append failed/);
  assert.equal(f.runtime.get(id).status, "running");
  f.failRecording(false);
  await f.complete(id, "recorded");
  assertCompleted(f.runtime, id, "recorded");
});
test("disconnect retains a recorded outcome without promising delivery", async (t) => {
  const f = await fixture(t),
    { id, child } = await f.running();
  await f.complete(id, "recorded");
  await f.runtime.dispose();
  await assert.rejects(child.tool("shepard_progress", { message: "lost" }), /disconnect|initialized/);
  assertCompleted(f.runtime, id, "recorded");
});
async function restored(t: test.TestContext) {
  const f = await fixture(t, { limit: 1 }),
    completed = await f.running();
  await f.complete(completed.id, "retained");
  const active = await f.running(),
    old = f.runtime.get(active.id);
  const workflow: TaskDetail = {
    taskId: "workflow",
    kind: "workflow",
    name: "lost",
    parentSessionId: "parent",
    status: "running",
    activity: "working",
    children: [active.id],
    questions: [],
    progress: [],
  };
  await f.runtime.dispose();
  assert.ok(old.kind === "child");
  const record = f.history.findLast((entry) => entry.kind === "child" && entry.taskId === active.id);
  assert.ok(record?.kind === "child");
  f.history.push({
    ...record,
    taskId: "other-parent-task",
    parentSessionId: "other-parent",
  });
  return {
    f,
    completed,
    active,
    old,
    workflow,
    runtime: f.restore([...f.history, { ...record, parentTaskId: "workflow" }, workflow]),
  };
}
test("history reconstructs facts without replaying lost coordinators", async (t) => {
  const { f, runtime, completed, active, old, workflow } = await restored(t);
  assert.equal(runtime.get(completed.id).status, "completed");
  const task = runtime.get(active.id);
  assert.ok(task.kind === "child" && task.connection === "disconnected" && task.status === old.status);
  assert.deepEqual(runtime.get("workflow"), {
    ...workflow,
    status: "stopped",
    cause: "coordinator_lost",
    activity: "unknown",
  });
  assert.equal(f.children.size, 2);
  assert.equal(f.host.visible("other-parent-task"), false);
  assert.throws(() => runtime.get("other-parent-task"), /Unknown owned/);
});
test("disconnected work occupies admission until explicitly relinquished", async (t) => {
  const { f, runtime, active } = await restored(t);
  await assert.rejects(runtime.send(active.id, "no"), /No usable child connection; live state is uncertain/);
  await runtime.control(active.id, "interrupt");
  const task = runtime.get(active.id);
  assert.ok(task.kind === "child" && task.pendingControl === "interrupt" && task.status === "running");
  assert.match(task.diagnostic ?? "", /Pi has not acknowledged/);
  const { taskId: queued } = await runtime.start("test", "new work", "Test session");
  assert.equal(runtime.get(queued).status, "queued");
  assert.equal(f.children.size, 2);
  await runtime.control(active.id, "close");
  assert.equal(runtime.get(active.id).status, "stopped");
  await until(() => runtime.get(queued).status === "running");
});
test("public controls reject hidden references before affecting owned work", async (t) => {
  const f = await fixture(t, { limit: 1 }),
    { id, child } = await f.running(),
    queued = await f.start("queued");
  const asking = child.tool("shepard_ask", { question: "Keep pending" });
  void asking.catch(() => {});
  await until(() => f.runtime.get(id).questions.some((question) => question.state === "pending"));
  const visible = f.host.visible;
  const visibility = t.mock.method(f.host, "visible", (taskId: string) => taskId !== id && visible(taskId));
  for (const cause of ["interrupt", "stop", "close"] as const)
    await assert.rejects(f.runtime.control(id, cause), /absent from the current branch/);
  f.runtime.pump();
  assert.equal(child.abortRequests(), 0);
  assert.deepEqual(f.closed, []);
  assert.equal(f.runtime.get(queued).status, "queued");
  assert.equal(f.children.size, 1);
  visibility.mock.restore();
  const task = f.runtime.get(id);
  assert.ok(task.kind === "child" && task.status === "running" && task.pendingControl === undefined);
  assert.equal(task.questions.at(-1)?.state, "pending");
});
test("wait rejects an unknown owned task", async (t) => {
  const f = await fixture(t);
  await assert.rejects(f.runtime.wait(["missing"], 1), /Unknown owned/);
});
test("wait timeout and cancellation leave work running", async (t) => {
  const f = await fixture(t),
    { id } = await f.running();
  assert.equal((await f.runtime.wait([id], 1)).reason, "timeout");
  const abort = new AbortController(),
    waiting = f.runtime.wait([id], 1000, abort.signal);
  abort.abort();
  await assert.rejects(waiting, /wait cancelled/);
  assert.equal(f.runtime.get(id).status, "running");
});
test("maximum wait arms the real native timer until caller cancellation", async (t) => {
  const f = await fixture(t),
    { id } = await f.running(),
    timer = t.mock.method(globalThis, "setTimeout"),
    abort = new AbortController(),
    waiting = f.runtime.wait([id], 2147483647, abort.signal);
  try {
    assert.ok(timer.mock.calls.some((call) => call.arguments[1] === 2147483647));
    assert.equal(await Promise.race([waiting.then(() => "settled"), delay(10).then(() => "pending")]), "pending");
    assert.equal(f.runtime.get(id).status, "running");
  } finally {
    abort.abort();
    await assert.rejects(waiting, /wait cancelled/);
  }
});
test("endpoint loss releases blocking questions without inferring success", async (t) => {
  const f = await fixture(t),
    { id, child } = await f.running(),
    question = child.tool("shepard_ask", { question: "Still there?" });
  void question.catch(() => {});
  await f.runtime.wait([id], 1000);
  assert.equal(f.runtime.get(id).activity, "waiting_for_parent");
  await f.runtime.dispose();
  await assert.rejects(question, /disconnected/);
  const task = f.runtime.get(id),
    summary = f.runtime.summaries().find((entry) => entry.taskId === id);
  assert.equal(task.status, "running");
  assert.ok(task.kind === "child" && task.connection === "disconnected");
  assert.equal(task.activity, "unknown");
  assert.ok(summary?.kind === "child" && summary.connection === "disconnected");
});
test("close relinquishes a task before a racing native exit", async (t) => {
  const f = await fixture(t, { limit: 1 }),
    { id, child } = await f.running(),
    question = child.tool("shepard_ask", { question: "Still pending?" });
  void question.catch(() => {});
  await f.runtime.wait([id], 1000);
  const queued = await f.start("after close");
  assert.equal(f.runtime.get(queued).status, "queued");
  t.mock.method(f.panes, "close", async () => {
    await child.emit("session_shutdown", { reason: "quit" });
  });
  const closed = await f.runtime.control(id, "close");
  assert.ok(closed.status === "stopped" && closed.cause === "close");
  assert.ok(!closed.questions.some((q) => q.state === "pending"));
  await assert.rejects(question, /cancelled|shut down|disconnected/);
  await f.running(queued);
});
test("failed pane close preserves stopped outcome and termination uncertainty", async (t) => {
  const f = await fixture(t),
    { id } = await f.running();
  const close = t.mock.method(f.panes, "close", async () => {
    throw new Error("Herdr close unconfirmed");
  });
  let joined: Promise<TaskDetail> | undefined;
  const record = f.host.record;
  t.mock.method(f.host, "record", (entry: TaskRecord, initial: boolean) => {
    if (!joined && entry.kind === "child" && entry.diagnostic?.startsWith("Native close unconfirmed:")) {
      joined = f.runtime.control(id, "close");
      void joined.catch(() => {});
    }
    return record(entry, initial);
  });
  await assert.rejects(f.runtime.control(id, "close"), /Herdr close unconfirmed/);
  assert.ok(joined);
  await assert.rejects(joined, /Herdr close unconfirmed/);
  const task = f.runtime.get(id);
  assert.ok(task.kind === "child" && task.status === "stopped" && task.cause === "close" && task.resource?.open);
  assert.match(task.diagnostic!, /Native close unconfirmed: Herdr close unconfirmed/);
  assert.equal(close.mock.callCount(), 1);
});
test("an interrupt during IPC cleanup cannot replace the close caller's failure", async (t) => {
  const cleanup = deferred(t);
  const f = await fixture(t),
    { id } = await f.running();
  const listener = f.runtime["live"].get(id)!.listener!;
  const dispose = listener.dispose;
  const held = t.mock.method(listener, "dispose", async () => {
    await cleanup.gate;
    await dispose();
  });
  t.mock.method(f.panes, "close", async () => {
    throw new Error("pane close failed");
  });
  const closing = f.runtime.control(id, "close");
  void closing.catch(() => {});
  try {
    await until(() => held.mock.callCount() === 1 && !!f.runtime.get(id).diagnostic?.includes("pane close failed"));
    const interrupted = await f.runtime.control(id, "interrupt");
    assert.match(interrupted.diagnostic!, /Pi has not acknowledged/);
  } finally {
    cleanup.release();
  }
  await assert.rejects(closing, /pane close failed/);
  const current = f.runtime.get(id);
  assert.ok(current.kind === "child" && current.resource?.open);
  assert.match(current.diagnostic!, /Pi has not acknowledged/);
});
for (const failCleanup of [false, true])
  test("native retry preserves each caller's result and confirmed closure, failCleanup=" + failCleanup, async (t) => {
    const cleanup = deferred(t);
    const f = await fixture(t),
      { id } = await f.running();
    const listener = f.runtime["live"].get(id)!.listener!;
    const disposeListener = listener.dispose;
    const cleanupError = new Error("IPC cleanup failed");
    const held = t.mock.method(listener, "dispose", async () => {
      await cleanup.gate;
      await disposeListener();
      if (failCleanup) throw cleanupError;
    });
    if (failCleanup) {
      const disposeRuntime = f.runtime.dispose.bind(f.runtime);
      t.mock.method(f.runtime, "dispose", () => disposeRuntime().catch(() => {}));
    }
    const failure = new Error("first native close failed");
    let attempts = 0;
    const close = t.mock.method(f.panes, "close", async () => {
      if (++attempts === 1) throw failure;
    });
    let firstSettled = false;
    const first = f.runtime.control(id, "close").finally(() => {
      firstSettled = true;
    });
    void first.catch(() => {});
    let retry: Promise<TaskDetail>;
    try {
      await until(() => held.mock.callCount() === 1 && !!f.runtime.get(id).diagnostic?.includes(failure.message));
      retry = f.runtime.control(id, "close");
      void retry.catch(() => {});
      await until(() => {
        const current = f.runtime.get(id);
        return current.kind === "child" && current.resource?.open === false;
      });
      assert.equal(firstSettled, false);
      assert.equal(close.mock.callCount(), 2);
    } finally {
      cleanup.release();
    }
    await assert.rejects(first, (error: unknown) => {
      assert.ok(error instanceof AggregateError && error.cause === failure);
      assert.deepEqual(error.errors, failCleanup ? [failure, cleanupError] : [failure]);
      return true;
    });
    if (failCleanup)
      await assert.rejects(retry, (error: unknown) => {
        assert.ok(error instanceof AggregateError && error.cause === cleanupError);
        assert.deepEqual(error.errors, [cleanupError]);
        return true;
      });
    else assert.deepEqual(await retry, f.runtime.get(id));
    const closed = f.runtime.get(id);
    assert.ok(closed.kind === "child" && closed.status === "stopped" && closed.cause === "close");
    assert.deepEqual(closed.resource, { kind: "pane", id: "pane-" + id, open: false });
    if (failCleanup) await assert.rejects(f.runtime.control(id, "close"), /IPC cleanup failed/);
    assert.equal(close.mock.callCount(), 2);
  });
for (const fail of [false, true])
  test("close retains pending abort after permission replacement fails, fail=" + fail, async (t) => {
    const f = await fixture(t),
      { id, child } = await f.running();
    await f.complete(id, "keep me");
    await f.runtime.control(id, "interrupt");
    const replacement = fakePermissions(f.bindings.get(id)!);
    t.mock.method(replacement.service, "connectDelegation", async () => {
      throw new Error("replacement permission failed");
    });
    t.mock.method(f.permissions.get(id)!.provider, "getPermissionsService", () => replacement.service);
    child.pi.events.emit("permissions:ready", {});
    await until(() => f.runtime.get(id).diagnostic?.includes("replacement permission failed") === true);
    t.mock.method(f.panes, "close", async () => {
      if (fail) throw new Error("pane close failed");
    });
    const close = f.runtime.control(id, "close");
    if (fail) await assert.rejects(close, /pane close failed/);
    else assert.deepEqual(await close, f.runtime.get(id));
    for (const task of [f.runtime.get(id), f.restore().get(id)]) {
      assert.ok(task.kind === "child" && task.status === "completed");
      assert.equal(task.response, "keep me");
      assert.equal(task.pendingControl, "interrupt");
      assert.equal(task.activity, "unknown");
      assert.match(task.diagnostic!, /Pi has not acknowledged.*interrupt/);
      assert.deepEqual(task.resource, { kind: "pane", id: "pane-" + id, open: fail });
    }
  });

test("hidden close result preserves the native cause without returning hidden detail", async (t) => {
  const held = deferred(t);
  const f = await fixture(t),
    { id } = await f.running();
  const failure = new Error("native close failed");
  const close = t.mock.method(f.panes, "close", async () => {
    await held.gate;
    throw failure;
  });
  const closing = f.runtime.control(id, "close");
  void closing.catch(() => {});
  await until(() => close.mock.callCount() === 1);
  t.mock.method(f.host, "visible", () => false);
  const count = f.history.length;
  held.release();
  await assert.rejects(closing, (error: unknown) => {
    assert.ok(error instanceof AggregateError);
    assert.equal(error.cause, failure);
    assert.match(error.message, /native close failed; .*absent from the current branch/);
    return true;
  });
  assert.equal(f.history.length, count);
});
test("native history appends noncumulative data and excludes activity", async (t) => {
  const f = await fixture(t),
    { id, child } = await f.running();
  for (let i = 0; i < 3; i++) await child.tool("shepard_progress", { message: String(i) });
  const count = f.history.length;
  await child.idle();
  await until(() => f.runtime.get(id).activity === "idle");
  assert.equal(f.history.length, count);
  const ask = child.tool("shepard_ask", { question: "Exact?" });
  await f.runtime.wait([id], 1000);
  await f.runtime.reply(id, f.runtime.get(id).questions[0].questionId, "answer");
  await ask;
  await f.complete(id, "record once");
  for (let i = 0; i < 3; i++) await child.tool("shepard_progress", { message: "after" + i });
  assert.equal(f.history.filter((e) => e.kind === "progress").length, 6);
  assert.equal(f.history.filter((e) => e.kind === "child" && e.status === "completed").length, 1);
  const snapshot = f.runtime.get(id);
  snapshot.progress[0].message = "mutated outside Runtime";
  snapshot.questions[0].question = "mutated outside Runtime";
  assert.equal(f.runtime.get(id).progress[0].message, "0");
  assert.equal(f.runtime.get(id).questions[0].question, "Exact?");
  for (const record of f.history) {
    for (const field of ["activity", "connection", "questions", "children"])
      assert.equal(Object.hasOwn(record, field), false);
    if (record.kind !== "progress") assert.equal(Object.hasOwn(record, "progress"), false);
  }
});
test("hydration restores journal data and writes only pending-question changes", async (t) => {
  const f = await fixture(t),
    { id, child } = await f.running();
  await child.tool("shepard_progress", { message: "retained progress" });
  const ask = child.tool("shepard_ask", { question: "Exact?" });
  await f.runtime.wait([id], 1000);
  await f.runtime.reply(id, f.runtime.get(id).questions[0].questionId, "answer");
  await ask;
  await f.complete(id, "record once");
  const pending = child.tool("shepard_ask", { question: "After completion?" });
  void pending.catch(() => {});
  await until(() => f.runtime.get(id).questions.some((q) => q.postTask && q.state === "pending"));
  await f.runtime.dispose();
  await assert.rejects(pending, /disconnected/);
  const before = f.history.length,
    recovered = f.restore();
  assert.equal(f.history.length, before + 1);
  const task = recovered.get(id);
  assert.deepEqual(
    task.progress.map((p) => p.message),
    ["retained progress"],
  );
  assert.deepEqual(
    task.questions.map((q) => q.state),
    ["replied", "cancelled"],
  );
  assertCompleted(recovered, id, "record once");
  f.restore();
  assert.equal(f.history.length, before + 1);
});
test("cancelled questions cannot become replied after a racing acknowledgement", async (t) => {
  const f = await fixture(t),
    { id, child } = await f.running(),
    asking = child.tool("shepard_ask", { question: "Race?" });
  await f.runtime.wait([id], 1000);
  const questionId = f.runtime.get(id).questions[0].questionId;
  const { gate: paneClose, release } = deferred(t);
  t.mock.method(f.panes, "close", () => paneClose);
  const closing = asking.then(() => f.runtime.control(id, "close"));
  try {
    await assert.rejects(
      f.runtime.reply(id, questionId, "reply"),
      /cancelled before reply confirmation|Shepard endpoint disconnected/,
    );
  } finally {
    release();
    await closing;
  }
  assert.equal(f.runtime.get(id).questions[0].state, "cancelled");
});

for (const candidate of ["silent", "disconnected"])
  test("unbound " + candidate + " candidates do not reserve the child identity or fail its startup", async (t) => {
    const server = captureServer(t),
      f = await fixture(t, { delay: true });
    const id = await f.start("legitimate assignment");
    await until(() => f.bindings.has(id));
    const accepted = once(server(), "connection");
    const socket = createConnection(f.bindings.get(id)!.endpoint);
    socket.on("error", () => {});
    t.after(() => socket.destroy());
    const [input] = await accepted;
    if (candidate === "disconnected") {
      const closed = once(input, "close");
      socket.destroy();
      await closed;
    }
    await f.children.get(id)!.emit("session_start");
    const { child } = await f.running(id);
    assert.deepEqual(child.messages, ["legitimate assignment"]);
    assert.equal(f.runtime.get(id).status, "running");
  });

const directLaunch = { name: "Check parser tests", prompt: "direct launch assignment" };
const workflowLaunch = { name: unicodeName, prompt: "workflow launch assignment" };
function observeAssignments(t: test.TestContext, { runtime }: Awaited<ReturnType<typeof fixture>>) {
  const submitted: [taskId: string, prompt: string][] = [];
  const connection = runtime.connection.bind(runtime);
  t.mock.method(runtime, "connection", (taskId: string) => {
    const rpc = connection(taskId);
    return new Proxy(rpc, {
      get(target, method, receiver) {
        if (method !== "assign") return Reflect.get(target, method, receiver);
        return (input: Parameters<ChildMethods["assign"]>[0]) => {
          submitted.push([taskId, input.prompt]);
          return rpc.assign(input);
        };
      },
    });
  });
  return submitted;
}
async function startNativeAssignments(f: Awaited<ReturnType<typeof fixture>>) {
  const { taskId: direct } = await f.runtime.start("test", directLaunch.prompt, `  ${directLaunch.name}  `);
  const { id: workflow } = await f.workflow(`
    export const retainChildren = true;
    export default async ctx => {
      const child = await ctx.run("one", {
        agent: "test", prompt: "${workflowLaunch.prompt}", name: "  ${workflowLaunch.name}  "
      });
      return { response: child.response };
    };
  `);
  return { direct, workflow };
}
function assertNoAssignmentArgs(argv: string[]) {
  for (const prompt of [directLaunch.prompt, workflowLaunch.prompt]) {
    assert.ok(
      argv.every((arg) => !arg.includes(prompt)),
      "assignment must not appear in native arguments",
    );
  }
}
function assertLaunchArgs(argv: string[], piOffset: number, name: string, sessionId: string) {
  assertNoAssignmentArgs(argv);
  const native = parseArgs(argv.slice(piOffset));
  assert.equal(native.name, name);
  assert.equal(native.sessionId, sessionId);
  assert.deepEqual(native.messages, []);
  return native;
}

test("direct and workflow busy starts share admission but have independent panes, budgets and readiness waits", async (t) => {
  testEnv(t, "PI_PACKAGE_DIR");
  const f = await fixture(t, { limit: 1, permissionDelay: true }),
    open = f.panes.open,
    inputs = new Map<string, Parameters<NativeAdapter["open"]>[0]>(),
    startup = new Map<string, ReturnType<typeof deferred>>(),
    attempts = new Map<string, number[]>(),
    commands: string[][] = [],
    claims: string[] = [];
  const source = "git:https://fixture:SYNTHETIC-CREDENTIAL-MARKER@example.invalid/org/package";
  await fs.writeFile(
    `${f.home}/agents/test.json`,
    JSON.stringify({ ...agent, disabledExtensions: [source, source + "-missing"] }),
  );
  const inventory = t.mock.fn(async () => [
    { path: shepardEntry, source },
    { path: fileURLToPath(new URL("./harness.ts", import.meta.url)), source },
    { path: "builtin:mcp" },
  ]);
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const timeout = t.mock.method(AbortSignal, "timeout", () => new AbortController().signal);
  const herdr = new Herdr(
    async (args, options) => {
      commands.push([...args]);
      if (args[0] === "tab") {
        const identity = JSON.parse(args[6].slice("SHEPARD_BINDING=".length));
        return { result: { root_pane: { pane_id: "busy-" + identity.taskId } } };
      }
      const input = inputs.get(args[6])!,
        id = input.binding.taskId;
      const seen = attempts.get(id) ?? [];
      seen.push(options!.timeout);
      attempts.set(id, seen);
      if (seen.length === 1) {
        now += 10000;
        throw busyError();
      }
      await open(input, () => {}); // An early exact-session readiness handshake, before native startup returns.
      await startup.get(id)!.gate;
      return {};
    },
    { env: "1", pane: "parent:p1", workspace: "parent-workspace" },
    undefined,
    inventory,
  );
  t.mock.method(
    f.panes,
    "open",
    (input: Parameters<NativeAdapter["open"]>[0], owned: Parameters<NativeAdapter["open"]>[1]) => {
      inputs.set("busy-" + input.binding.taskId, input);
      startup.set(input.binding.taskId, deferred(t));
      return herdr.open(input, (pane) => {
        claims.push(pane.id);
        owned(pane);
      });
    },
  );
  const submitted = observeAssignments(t, f);
  const { direct, workflow } = await startNativeAssignments(f);
  await until(() => f.runtime.get(workflow).children.length === 1 && f.releasePermission.has(direct));
  const nested = f.runtime.get(workflow).children[0];
  assert.equal(f.runtime.get(nested).status, "queued");
  f.releasePermission.get(direct)!();
  await until(() => f.runtime["live"].get(direct)?.binding?.ready === true);
  assert.equal(timeout.mock.callCount(), 0, "busy startup and an early handshake do not consume readiness time");
  assert.deepEqual(submitted, [], "readiness alone does not submit an assignment");
  assert.equal(commands.filter((args) => args[0] === "tab").length, 1);
  startup.get(direct)!.release();
  const { child: directChild } = await f.running(direct);
  assert.deepEqual(directChild.messages, [directLaunch.prompt]);
  assert.equal(timeout.mock.callCount(), 1);
  await f.complete(direct);
  await until(() => f.releasePermission.has(nested));
  assert.equal(f.runtime.get(nested).status, "starting");
  assert.equal(timeout.mock.callCount(), 1);
  startup.get(nested)!.release();
  await until(() => timeout.mock.callCount() === 2);
  assert.deepEqual(submitted, [[direct, directLaunch.prompt]], "startup alone does not submit an assignment");
  f.releasePermission.get(nested)!();
  const { child: nestedChild } = await f.running(nested);
  assert.deepEqual(nestedChild.messages, [workflowLaunch.prompt]);
  await f.complete(nested);
  assert.ok(timeout.mock.calls.every((call) => call.arguments[0] === 30000));
  assert.equal((await f.settled(workflow)).status, "completed");
  assert.deepEqual(submitted, [
    [direct, directLaunch.prompt],
    [nested, workflowLaunch.prompt],
  ]);
  assert.deepEqual(directChild.messages, [directLaunch.prompt]);
  assert.deepEqual(nestedChild.messages, [workflowLaunch.prompt]);
  assert.equal(f.runtime.summaries().length, 3, "exactly two assignments and one workflow");
  assert.equal(f.children.size, 2);
  assert.deepEqual(claims, ["busy-" + direct, "busy-" + nested]);
  assert.equal(inventory.mock.callCount(), 2);
  const notices = [
    "test: disabledExtensions[0]: Shepard protocol entry is required",
    "test: disabledExtensions[1]: unmatched",
  ];
  assert.deepEqual(f.diagnostics, [...notices, ...notices]);
  for (const [taskId, name] of [
    [direct, directLaunch.name],
    [nested, workflowLaunch.name],
  ]) {
    const pane = "busy-" + taskId;
    const task = f.runtime.get(taskId);
    assert.ok(task.kind === "child");
    const [first, ...retries] = commands.filter((args) => args[0] === "agent" && args[6] === pane);
    assert.ok(first, "agent starts in its owned pane");
    assert.equal(first[2], "shp-" + taskId.slice(0, 24));
    for (const retry of retries) assert.deepEqual(retry, first);
    const native = assertLaunchArgs(first, first.indexOf("--") + 1, name, task.sessionId);
    assert.deepEqual(native.tools, ["read", "shepard_progress", "shepard_ask", "shepard_complete"]);
    assert.equal(native.noExtensions, true);
    assert.deepEqual(native.extensions, [shepardEntry, "builtin:mcp"]);
  }
  assert.notEqual(f.bindings.get(direct)!.sessionId, f.bindings.get(nested)!.sessionId);
  assert.deepEqual(
    [...attempts.values()],
    [
      [35000, 25000],
      [35000, 25000],
    ],
  );
  const tabs = commands.filter((args) => args[0] === "tab");
  assertNoAssignmentArgs(tabs.flat());
  assert.deepEqual(
    tabs.map((args) => args.slice(-2)),
    [
      ["--workspace", "parent-workspace"],
      ["--workspace", "parent-workspace"],
    ],
    "both direct and queued workflow tabs target the parent workspace",
  );
  assert.deepEqual(f.closed, []);
});
// Exercise the real adapter/Runtime boundary while controlling core's replies and the Pi bridge.
async function coreRuntime(
  t: test.TestContext,
  options: Parameters<typeof fixture>[1] = {},
  inventory?: ConstructorParameters<typeof Herdr>[3],
) {
  await mockPiPath(t);
  const runs = new Map<
    string,
    {
      address: string;
      release: () => void;
      result: { state: string; reason: string | null };
    }
  >();
  t.after(() => {
    for (const run of runs.values()) run.release();
  });
  const f = await fixture(t, options);
  const connectPi = f.panes.open;
  const inputs = new Map<string, Parameters<NativeAdapter["open"]>[0]>();
  const tui = t.mock.fn(async () => assert.fail("core never invokes the TUI launcher"));
  const core = t.mock.fn(async (_program: string, _args: string[], input: string, timeout: number) => {
    assert.equal(timeout, 35_000);
    const { method, params } = JSON.parse(input);
    assert.equal(method, "terminal.run");
    const { taskId } = JSON.parse(params.env.SHEPARD_BINDING);
    assert.equal(params.labels["shepard.task"], taskId);
    const { gate, release } = deferred(t);
    const run = { address: "t" + (7 + runs.size), release, result: { state: "live", reason: null } };
    runs.set(taskId, run);
    await connectPi(inputs.get(taskId)!, () => {}); // Early child connection, after native handoff.
    await gate;
    return JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      result: {
        address: run.address,
        parent: params.parent,
        labels: params.labels,
        ...run.result,
      },
    });
  });
  const herdr = new Herdr(tui, { terminal: "t1" }, core, inventory);
  t.mock.method(f.panes, "checkParent", herdr.checkParent.bind(herdr));
  t.mock.method(f.panes, "open", (...[input, owned]: Parameters<NativeAdapter["open"]>) => {
    inputs.set(input.binding.taskId, input);
    return herdr.open(input, owned);
  });
  t.after(() => assert.equal(tui.mock.callCount(), 0));
  return { ...f, runs, core, herdr };
}

test("excluding the permission provider does not dispatch or retry without exact-session readiness", async (t) => {
  testEnv(t, "PI_PACKAGE_DIR");
  const source = "npm:@gotgenes/pi-permission-system";
  const f = await coreRuntime(t, { delay: true }, async () => [
    { path: fileURLToPath(new URL("./harness.ts", import.meta.url)), source },
  ]);
  await fs.writeFile(`${f.home}/agents/test.json`, JSON.stringify({ ...agent, disabledExtensions: [source] }));
  const deadline = new AbortController();
  const timeout = t.mock.method(AbortSignal, "timeout", () => deadline.signal);
  const id = await f.start("never dispatch");
  await until(() => f.children.has(id));
  const { argv, env } = JSON.parse(f.core.mock.calls[0].arguments[2]).params;
  const native = parseArgs(argv.slice(1));
  assert.equal(native.noExtensions, true);
  assert.deepEqual(native.extensions, [shepardEntry]);
  assert.equal(env.PI_PERMISSION_DELEGATION_REQUIRED, "1");
  const lookup = t.mock.method(f.permissions.get(id)!.provider, "getPermissionsService", () => undefined);
  const child = f.children.get(id)!;
  await child.emit("session_start");
  f.runs.get(id)!.release();
  await until(() => timeout.mock.callCount() > 0 && lookup.mock.callCount() > 0);
  assert.equal(lookup.mock.calls[0].arguments[0], f.bindings.get(id)!.sessionId);
  deadline.abort(new DOMException("Readiness expired", "TimeoutError"));
  const task = await f.settled(id);
  assert.ok(task.status === "failed");
  assert.match(task.error, /initialization timed out/);
  assert.deepEqual(child.messages, []);
  assert.equal(f.core.mock.callCount(), 1);
});

async function dispatchedCoreChild(f: Awaited<ReturnType<typeof coreRuntime>>) {
  const id = await f.start("core assignment");
  await until(() => f.runs.has(id));
  f.runs.get(id)!.release();
  return f.running(id);
}

function coreHistory(taskId: string, address = "t7") {
  return {
    kind: "child",
    taskId,
    parentSessionId: "parent",
    agent: "test",
    model: "p/m",
    cwd: process.cwd(),
    sessionId: "native-history",
    resource: { kind: "terminal", id: address, open: true },
  } as const satisfies Partial<TaskRecord>;
}

test("core direct and queued workflow children dispatch once after native startup and current readiness", async (t) => {
  for (const key of Object.keys(process.env)) if (/^(?:IN_NIX_|NIX_|DIRENV_)/.test(key)) testEnv(t, key);
  testEnv(t, "SHEPARD_TEST_EXPORT", "before queue release");
  const f = await coreRuntime(t, { limit: 1, permissionDelay: true });
  const submitted = observeAssignments(t, f);
  const timeout = t.mock.method(AbortSignal, "timeout");
  const { direct, workflow } = await startNativeAssignments(f);
  await until(
    () => f.runtime.get(workflow).children.length === 1 && f.runs.has(direct) && f.releasePermission.has(direct),
  );
  const nested = f.runtime.get(workflow).children[0];
  assert.equal(f.runtime.get(nested).status, "queued");
  assert.equal(f.runs.size, 1);
  process.env.SHEPARD_TEST_EXPORT = "";
  f.releasePermission.get(direct)!();
  await until(() => f.runtime["live"].get(direct)?.binding?.ready === true);
  assert.deepEqual(submitted, [], "readiness alone does not submit an assignment");
  f.runs.get(direct)!.release();
  const { child: directChild } = await f.running(direct);
  assert.deepEqual(directChild.messages, [directLaunch.prompt]);
  await directChild.idle();
  assert.equal(f.runtime.get(direct).status, "running");
  await f.complete(direct);
  await until(() => f.runs.has(nested) && f.releasePermission.has(nested));
  f.runs.get(nested)!.release();
  await until(() => timeout.mock.callCount() === 2);
  assert.deepEqual(submitted, [[direct, directLaunch.prompt]], "startup alone does not submit an assignment");
  f.releasePermission.get(nested)!();
  const { child: nestedChild } = await f.running(nested);
  assert.deepEqual(nestedChild.messages, [workflowLaunch.prompt]);
  await f.complete(nested, "workflow response");
  const result = await f.settled(workflow);
  assert.ok(result.kind === "workflow" && result.status === "completed");
  assert.deepEqual(result.result, { response: "workflow response" });
  await assert.rejects(f.runtime.control(workflow, "close"), /Workflow supports stop, not close/);
  assert.deepEqual(submitted, [
    [direct, directLaunch.prompt],
    [nested, workflowLaunch.prompt],
  ]);
  assert.deepEqual(directChild.messages, [directLaunch.prompt]);
  assert.deepEqual(nestedChild.messages, [workflowLaunch.prompt]);
  assert.equal(f.core.mock.callCount(), 2);
  for (const [index, [id, name, expectedExport]] of [
    [direct, directLaunch.name, "before queue release"],
    [nested, workflowLaunch.name, ""],
  ].entries()) {
    const task = f.runtime.get(id);
    assert.ok(task.kind === "child");
    assert.deepEqual(task.resource, { kind: "terminal", id: "t" + (7 + index), open: true });
    const { argv, env, labels, parent } = JSON.parse(f.core.mock.calls[index].arguments[2]).params;
    assert.equal(env.SHEPARD_TEST_EXPORT, expectedExport);
    assertLaunchArgs(argv, 1, name, task.sessionId);
    assert.equal(parent, "t1");
    assert.deepEqual(labels, { "shepard.task": id });
    const identity = {
      endpoint: f.bindings.get(id)!.endpoint,
      taskId: id,
      parentSessionId: f.host.sessionId,
      sessionId: task.sessionId,
      agentName: "test",
      model: "p/m",
    };
    assert.deepEqual(JSON.parse(env.SHEPARD_BINDING), identity);
    assert.deepEqual(f.permissions.get(id)!.identities, [
      { ...identity, childSessionId: task.sessionId, childCwd: f.host.cwd },
    ]);
  }
  assert.deepEqual(f.closed, []);
});

test("core launch failure keeps inherited credentials out of task history and inspection", async (t) => {
  const credential = "synthetic-runtime-credential";
  testEnv(t, "SHEPARD_TEST_CREDENTIAL", credential);
  const f = await coreRuntime(t);
  f.core.mock.mockImplementation(async (_program, _args, input) =>
    JSON.stringify({ jsonrpc: "2.0", id: 1, error: { message: input, data: { kind: "spawn_failed" } } }),
  );
  const id = await f.start("never dispatch");
  const task = await f.settled(id);
  assert.ok(task.status === "failed" && /terminal\.run failed: spawn_failed/.test(task.error));
  assert.equal(f.core.mock.callCount(), 1);
  const { env } = JSON.parse(f.core.mock.calls[0].arguments[2]).params;
  assert.ok(env.SHEPARD_TEST_CREDENTIAL === credential, "credential must reach core via env");
  assert.ok(!JSON.stringify(f.runtime.get(id)).includes(credential), "inherited credential in inspection");
  assert.ok(!JSON.stringify(f.history).includes(credential), "inherited credential in task history");
  assert.ok(!JSON.stringify(f.diagnostics).includes(credential), "inherited credential in host diagnostics");
  assert.equal(f.restore().get(id).status, "failed");
});

for (const [scenario, reply, expected] of [
  ["missing result", null, /no terminal result/],
  ["missing state", { state: undefined }, /malformed terminal state/],
  ["wrong address", { address: "t8", state: "finished" }, /address mismatch/],
] as const)
  test(`core shutdown probe rejects ${scenario}`, async (t) => {
    const pane = t.mock.fn(async () => assert.fail("core must not call the TUI CLI"));
    const owned = { address: "t7", labels: { "shepard.task": "child" }, state: "finished" };
    const core = t.mock.fn(async (program: string, args: string[], input: string, timeout: number) => {
      assert.equal(program, "hc");
      assert.deepEqual(args, ["connect"]);
      assert.deepEqual(JSON.parse(input), {
        jsonrpc: "2.0",
        id: 1,
        method: "terminal.get",
        params: { terminal: "t7" },
      });
      assert.equal(timeout, 1000);
      return JSON.stringify({ jsonrpc: "2.0", id: 1, result: reply && { ...owned, ...reply } });
    });
    const herdr = new Herdr(pane, { terminal: "t1" }, core);
    await assert.rejects(herdr.probeShutdown({ kind: "terminal", id: "t7", open: true }, "child", 1000), expected);
    assert.equal(core.mock.callCount(), 1);
    assert.equal(pane.mock.callCount(), 0);
  });

async function waitForRemovedEndpoint(path: string) {
  await until(() =>
    fs.stat(path).then(
      () => false,
      (error) => error.code === "ENOENT",
    ),
  );
}

test(
  "core shutdown hook receives its bridge reply before core can confirm process exit",
  { timeout: 5000 },
  async (t) => {
    const exit = deferred(t),
      acknowledgement = deferred(t);
    const f = await coreRuntime(t);
    t.mock.method(f.panes, "probeShutdown", f.herdr.probeShutdown.bind(f.herdr));
    t.mock.method(f.panes, "close", f.herdr.close.bind(f.herdr));
    const { id: workflow } = await f.workflow(`
      export default async ctx => ({ response: (await ctx.run("one", {agent:"test", prompt:"work"})).response });
    `);
    await until(() => f.runtime.get(workflow).children.length === 1);
    const id = f.runtime.get(workflow).children[0];
    await until(() => f.runs.has(id));
    f.runs.get(id)!.release();
    const { child } = await f.running(id);
    await child.emit("agent_start");
    let clock = 0;
    t.mock.method(performance, "now", () => clock);
    let first = true;
    const get = t.mock.fn(async (_program: string, _args: string[], input: string) => {
      assert.equal(JSON.parse(input).method, "terminal.get");
      const state = first ? "live" : "finished";
      first = false;
      await exit.gate;
      if (state === "finished") clock = 35_001;
      return JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        result: { address: "t7", labels: { "shepard.task": id }, state },
      });
    });
    f.core.mock.mockImplementation(get);
    const methods = f.runtime.connection(id).$functions as Pick<ParentMethods, "complete">;
    const complete = methods.complete;
    // Accept the task through the real binding but hold the completion RPC reply before it goes on the wire.
    t.mock.method(methods, "complete", async (...args: Parameters<typeof complete>) => {
      const accepted = complete(...args);
      await acknowledgement.gate;
      return accepted;
    });
    const endpoint = dirname(f.bindings.get(id)!.endpoint);
    let acknowledged = false;
    const completing = child.tool("shepard_complete", { response: "first result" }).then((result) => {
      acknowledged = true;
      return result;
    });
    void completing.catch(() => {});
    const report = await f.settled(workflow);
    assert.ok(report.kind === "workflow" && report.status === "completed");
    assert.deepEqual(report.result, { response: "first result" });
    await until(() => child.shutdownRequests() === 1);
    assert.equal(acknowledged, false);
    assert.equal(get.mock.callCount(), 0);
    assert.equal(child.shutdownFinished(), undefined);
    assert.ok(await fs.stat(endpoint));
    acknowledgement.release();
    assert.equal((await completing).terminate, true);
    assert.equal(child.shutdownFinished(), undefined);
    await child.emit("agent_settled");
    await child.shutdownFinished();
    await until(() => get.mock.callCount() === 1);
    const beforeExit = f.runtime.get(id);
    assert.ok(beforeExit.kind === "child" && beforeExit.resource?.open);
    assert.ok(await fs.stat(endpoint));
    exit.release();
    await waitForRemovedEndpoint(endpoint);
    assert.equal(get.mock.callCount(), 2);
    const result = f.runtime.get(id);
    assert.ok(result.kind === "child" && result.status === "completed" && result.response === "first result");
    assert.deepEqual(result.resource, { kind: "terminal", id: "t7", open: false });
    assert.ok(await fs.stat(join(f.host.instructionDirectory, id + ".md")));
    assert.deepEqual(f.restore().get(id).status, "completed");
    assert.equal(f.diagnostics.length, 1);
    assert.ok(f.diagnostics[0].includes(id));
    assert.match(f.diagnostics[0], /native closure confirmed.*observation timed out/);
  },
);

async function workflowChild(f: Awaited<ReturnType<typeof fixture>>) {
  const { id } = await f.workflow(`export default async ctx => ({
    response: (await ctx.run('child', {agent:'test', prompt:'work'})).response
  });`);
  await until(() => f.runtime.get(id).children.length === 1);
  return f.running(f.runtime.get(id).children[0]);
}

async function coreWorkflowChild(f: Awaited<ReturnType<typeof coreRuntime>>) {
  const starting = workflowChild(f);
  await until(() => f.runs.size === 1);
  f.runs.values().next().value!.release();
  return starting;
}

for (const automaticFirst of [true, false])
  test(`failed explicit core close does not erase independent closure (automatic first: ${automaticFirst})`, async (t) => {
    const automatic = deferred(t),
      explicit = deferred(t);
    const f = await coreRuntime(t);
    t.mock.method(f.panes, "probeShutdown", f.herdr.probeShutdown.bind(f.herdr));
    t.mock.method(f.panes, "close", f.herdr.close.bind(f.herdr));
    const { id } = await coreWorkflowChild(f);
    const endpoint = f.bindings.get(id)!.endpoint;
    let lookups = 0;
    f.core.mock.mockImplementation(async (_program, _args, input) => {
      const { method, params } = JSON.parse(input);
      assert.equal(method, "terminal.get");
      assert.deepEqual(params, { terminal: "t7" });
      if (++lookups === 1) {
        await automatic.gate;
        return JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          result: { address: "t7", labels: { "shepard.task": id }, state: "finished" },
        });
      }
      await explicit.gate;
      return JSON.stringify({ jsonrpc: "2.0", id: 1, error: { data: { kind: "unavailable" } } });
    });
    await f.complete(id, "immutable");
    await until(() => lookups === 1);
    assert.ok((await fs.stat(endpoint)).isSocket());
    const failed = assert.rejects(f.runtime.control(id, "close"), /ownership unconfirmed.*unavailable/);
    void failed.catch(() => {});
    await until(() => lookups === 2);
    const closed = () => {
      const task = f.runtime.get(id);
      return task.kind === "child" && task.resource?.open === false;
    };
    if (automaticFirst) {
      automatic.release();
      await until(closed);
      explicit.release();
      await failed;
    } else {
      explicit.release();
      await failed;
      assert.equal(closed(), false, "the failed explicit attempt has no closure evidence");
      assert.match(f.runtime.get(id).diagnostic!, /Native close unconfirmed/);
      automatic.release();
      await until(closed);
    }
    await waitForRemovedEndpoint(endpoint);
    assertCompleted(f.runtime, id, "immutable");
    assert.ok(closed());
    assert.equal(lookups, 2);
    assert.deepEqual(f.diagnostics, []);
    const replayed = f.restore().get(id);
    assert.ok(replayed.kind === "child" && replayed.resource?.open === false);
    assert.doesNotMatch(replayed.diagnostic ?? "", /Native close unconfirmed/);
  });

test("a live core terminal is probed promptly, with increasing delays inside one budget", async (t) => {
  const retry = deferred(t);
  const f = await coreRuntime(t);
  t.mock.method(f.panes, "probeShutdown", f.herdr.probeShutdown.bind(f.herdr));
  const { id } = await coreWorkflowChild(f);
  let clock = 0;
  t.mock.method(performance, "now", () => clock);
  const timeouts: number[] = [];
  f.core.mock.mockImplementation(async (_program, _args, input, timeout) => {
    assert.equal(JSON.parse(input).method, "terminal.get");
    timeouts.push(timeout);
    if (timeouts.length === 1) await retry.gate;
    return JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      result: { address: "t7", labels: { "shepard.task": id }, state: "live" },
    });
  });
  await f.complete(id);
  await until(() => timeouts.length === 1);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  retry.release();
  const turn = () => new Promise<void>((resolve) => setImmediate(resolve));
  await turn();
  const advance = async (ms: number) => {
    clock += ms;
    t.mock.timers.tick(ms);
    await turn();
  };
  assert.deepEqual(timeouts, [35000]);
  await advance(100);
  assert.deepEqual(timeouts, [35000, 34900]);
  await advance(199);
  assert.deepEqual(timeouts, [35000, 34900]);
  await advance(1);
  assert.deepEqual(timeouts, [35000, 34900, 34700]);
  await advance(34700);
  assert.equal(timeouts.length, 3);
  assert.deepEqual(f.closed, []);
  assert.match(f.diagnostics.join("\n"), /timed out/);
  const task = f.runtime.get(id);
  assert.ok(task.kind === "child" && task.resource?.open);
});

const shellForeground = {
  shell_pid: 20,
  foreground_process_group_id: 20,
  foreground_processes: [{ pid: 20, name: "sh" }],
};
const piForeground = { foreground_process_group_id: 21, foreground_processes: [{ pid: 21, name: "pi" }] };
for (const [scenario, processInfo, probes, expires, expected, endpointReleased] of [
  ["shell returns after Pi exits", {}, 2, false, undefined, true],
  ["shell confirmed at expiry", {}, 1, true, /timed out/, true],
  [
    "new foreground job",
    { foreground_process_group_id: 22, foreground_processes: [{ pid: 22, name: "job" }] },
    2,
    true,
    /timed out/,
    false,
  ],
  ["another process in shell group", { foreground_processes: [{ pid: 20 }, { pid: 22 }] }, 2, true, /timed out/, false],
  ["shell is not the foreground process", { foreground_processes: [{ pid: 22 }] }, 2, true, /timed out/, false],
  [
    "native command timeout before observation expiry",
    Object.assign(new Error("Command failed"), { killed: true, signal: "SIGTERM", code: null }),
    1,
    false,
    /pane process-info command timed out/,
    false,
  ],
  [
    "independent native command failure at expiry",
    Object.assign(new Error("Native pane inquiry failed"), { killed: true, signal: "SIGKILL", code: null }),
    1,
    true,
    /Native pane inquiry failed/,
    false,
  ],
  ["missing process info", null, 1, false, /Missing Herdr pane process information/, false],
  ["missing list", { foreground_processes: undefined }, 1, false, /Incomplete/, false],
  ["wrong pane", { pane_id: "different-pane" }, 1, false, /identity mismatch/, false],
] as const)
  test(`TUI graceful observation offline: ${scenario}`, async (t) => {
    const f = await fixture(t);
    const { id, child } = await workflowChild(f);
    const paneId = "pane-" + id;
    const endpoint = f.bindings.get(id)!.endpoint;
    let clock = 0,
      checks = 0;
    t.mock.method(performance, "now", () => clock);
    const expiry = new AbortController();
    const nativeTimeout = AbortSignal.timeout;
    t.mock.method(AbortSignal, "timeout", (ms: number) => (ms === 35_000 ? expiry.signal : nativeTimeout(ms)));
    const command = t.mock.fn(async (args: string[], options?: { timeout: number }) => {
      assert.equal(child.shutdownRequests(), 1);
      if (args[1] === "close") {
        assert.equal(options, undefined);
        assert.deepEqual(args, ["pane", "close", paneId]);
        return {};
      }
      assert.deepEqual(args, ["pane", "process-info", "--pane", paneId]);
      assert.equal(options?.timeout, 35_000 - clock);
      const atPi = scenario === "shell returns after Pi exits" && checks === 0;
      checks++;
      clock = expires && checks === probes ? 35_000 : clock + 1000;
      if (processInfo instanceof Error) {
        if (expires) expiry.abort();
        throw processInfo;
      }
      return {
        result: {
          type: "pane_process_info",
          process_info:
            processInfo === null
              ? undefined
              : { pane_id: paneId, ...shellForeground, ...(atPi ? piForeground : processInfo) },
        },
      };
    });
    const herdr = new Herdr(command);
    t.mock.method(f.panes, "probeShutdown", herdr.probeShutdown.bind(herdr));
    t.mock.method(f.panes, "close", herdr.close.bind(herdr));
    if (scenario === "missing process info") t.mock.timers.enable({ apis: ["setTimeout"] });
    await f.complete(id);
    await until(() => {
      const task = f.runtime.get(id);
      return expected ? f.diagnostics.length > 0 : task.kind === "child" && task.resource?.open === false;
    });
    if (scenario === "missing process info") {
      clock += 200;
      t.mock.timers.tick(200);
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.equal(f.diagnostics.length, 1);
    }
    const result = f.runtime.get(id);
    assert.ok(result.kind === "child" && result.status === "completed");
    assert.equal(result.resource?.open, !!expected);
    assert.equal(checks, probes);
    assert.equal(command.mock.callCount(), probes + (expected ? 0 : 1));
    if (expected) {
      assert.equal(f.diagnostics.length, 1);
      assert.ok(f.diagnostics[0].includes(id));
      assert.match(f.diagnostics[0], expected);
    } else assert.deepEqual(f.diagnostics, []);
    if (endpointReleased) await waitForRemovedEndpoint(dirname(endpoint));
    else assert.ok((await fs.stat(endpoint)).isSocket());
  });

test("TUI cleanup does not trust Windows' synthetic foreground group", async (t) => {
  const command = t.mock.fn(async () => assert.fail("synthetic group is not native evidence"));
  const herdr = new Herdr(command, { env: "1", pane: "parent", workspace: "test" });
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { ...platform, value: "win32" });
  try {
    await assert.rejects(
      herdr.probeShutdown({ kind: "pane", id: "child-pane", open: true }, "child", 1000),
      /does not report a native pane foreground group/,
    );
    assert.equal(command.mock.callCount(), 0);
  } finally {
    Object.defineProperty(process, "platform", platform);
  }
});

for (const fail of [false, true])
  test(`explicit caller joins one automatic pane close (native failure: ${fail})`, async (t) => {
    const closing = deferred(t);
    const f = await fixture(t);
    const { id } = await workflowChild(f);
    let clock = 0;
    t.mock.method(performance, "now", () => clock);
    const pane = t.mock.fn(async (args: string[], options?: { timeout: number }) => {
      if (args[1] === "process-info") {
        clock = 34_999.5;
        return { result: { type: "pane_process_info", process_info: { pane_id: "pane-" + id, ...shellForeground } } };
      }
      assert.deepEqual(args, ["pane", "close", "pane-" + id]);
      assert.equal(options, undefined, "use the regular native command timeout");
      await closing.gate;
      if (fail) throw new Error("shared native pane close failed");
      return {};
    });
    const herdr = new Herdr(pane);
    t.mock.method(f.panes, "probeShutdown", herdr.probeShutdown.bind(herdr));
    t.mock.method(f.panes, "close", herdr.close.bind(herdr));
    await f.complete(id);
    await until(() => pane.mock.callCount() === 2);
    const explicit = f.runtime.control(id, "close");
    clock = 35_001;
    closing.release();
    if (fail) {
      await assert.rejects(explicit, /shared native pane close failed/);
      await until(() => f.diagnostics.length === 1);
      assert.match(f.diagnostics[0], /shared native pane close failed/);
      for (const task of [f.runtime.get(id), f.restore().get(id)]) {
        assert.ok(task.kind === "child" && task.resource?.open);
        assert.match(task.diagnostic!, /Native close unconfirmed: shared native pane close failed/);
      }
    } else {
      const result = await explicit;
      assert.ok(result.kind === "child" && result.resource?.open === false);
    }
    assert.equal(pane.mock.callCount(), 2);
  });

for (const boundary of ["reload", "resume", "disconnect", "shutdown request fails"] as const)
  test(`graceful cleanup keeps the resource open without a quit indication: ${boundary}`, async (t) => {
    const f = await fixture(t);
    const { id, child } = await workflowChild(f);
    await child.emit("agent_start");
    const endpoint = dirname(f.bindings.get(id)!.endpoint);
    if (boundary === "shutdown request fails")
      t.mock.method(child.ctx, "shutdown", () => {
        throw new Error("native shutdown unavailable");
      });
    const observe = t.mock.method(f.panes, "probeShutdown");
    await f.complete(id);
    if (boundary !== "shutdown request fails") await until(() => child.shutdownRequests() === 1);
    if (boundary === "reload" || boundary === "resume") await child.emit("session_shutdown", { reason: boundary });
    if (boundary === "disconnect") f.runtime["live"].get(id)!.binding!.channel!.dispose();
    await until(() => f.diagnostics.length > 0);
    assert.equal(observe.mock.callCount(), 0);
    assert.deepEqual(f.closed, []);
    assert.ok(await fs.stat(endpoint));
    const task = f.runtime.get(id);
    assert.ok(task.kind === "child" && task.status === "completed" && task.resource?.open);
    assert.equal(f.diagnostics.length, 1);
    assert.ok(f.diagnostics[0].includes(id));
    assert.match(
      f.diagnostics[0],
      boundary === "shutdown request fails" ? /native shutdown unavailable/ : /binding.*lost|endpoint disconnected/,
    );
  });

async function replaceCleanupBinding(t: test.TestContext, f: Awaited<ReturnType<typeof fixture>>, id: string) {
  const binding = f.bindings.get(id)!;
  const replacement = fakePi(binding);
  const sessionFile = "/native/replacement.jsonl";
  t.mock.method(replacement.ctx.sessionManager, "getSessionFile", () => sessionFile);
  const original = f.runtime.get(id);
  assert.ok(original.kind === "child" && original.sessionFile !== sessionFile);
  childExtension(replacement.pi, binding, async () => fakePermissions(binding).provider);
  await replacement.emit("session_start");
  await until(() => {
    const task = f.runtime.get(id);
    return task.kind === "child" && task.sessionFile === sessionFile;
  });
  t.after(() => replacement.emit("session_shutdown", { reason: "reload" }));
  return replacement;
}

for (const boundary of ["replacement", "retirement", "explicit close", "explicit close fails"] as const)
  test(`graceful observation stops at ${boundary} and joins in-flight native work`, async (t) => {
    const probe = deferred(t);
    const f = await fixture(t);
    const { id, child } = await workflowChild(f);
    const observe = t.mock.method(f.panes, "probeShutdown", () => probe.gate.then(() => true));
    const close = t.mock.method(f.panes, "close", async () => {
      if (boundary === "explicit close fails") throw new Error("explicit attempt failed");
    });
    await f.complete(id);
    await until(() => observe.mock.callCount() === 1);
    await child.shutdownFinished();
    const explicit = boundary.startsWith("explicit");
    const replacement = boundary === "replacement" ? await replaceCleanupBinding(t, f, id) : undefined;
    if (boundary === "explicit close") await f.runtime.control(id, "close");
    if (boundary === "explicit close fails")
      await assert.rejects(f.runtime.control(id, "close"), /explicit attempt failed/);
    let retired = false;
    const retiring = replacement
      ? undefined
      : f.runtime.dispose().then(() => {
          retired = true;
        });
    if (retiring) {
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.equal(retired, false, "retirement joins the native observation even after explicit disposal");
    }
    assert.equal(close.mock.callCount(), explicit ? 1 : 0);
    probe.release();
    if (replacement) await until(() => f.diagnostics.length > 0);
    await retiring;
    assert.equal(close.mock.callCount(), explicit ? 1 : 0);
    const task = f.runtime.get(id);
    assert.ok(task.kind === "child" && task.status === "completed");
    assert.equal(task.resource?.open, boundary !== "explicit close");
    if (replacement) {
      assert.ok(f.diagnostics.some((message) => message.includes(id) && /binding.*replaced/.test(message)));
      await f.runtime.send(id, "continue after observation");
      assert.deepEqual(replacement.messages, ["continue after observation"]);
      assert.ok((await fs.stat(f.bindings.get(id)!.endpoint)).isSocket());
    }
  });

for (const matches of [true, false])
  test(`core observation with a replacement binding checks native ownership (matches: ${matches})`, async (t) => {
    const probe = deferred(t);
    const f = await coreRuntime(t);
    t.mock.method(f.panes, "probeShutdown", f.herdr.probeShutdown.bind(f.herdr));
    const { id } = await coreWorkflowChild(f);
    const endpoint = f.bindings.get(id)!.endpoint;
    const lookup = t.mock.fn(async (_program: string, _args: string[], input: string) => {
      assert.equal(JSON.parse(input).method, "terminal.get");
      await probe.gate;
      return JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        result: { address: "t7", labels: { "shepard.task": matches ? id : "other" }, state: "finished" },
      });
    });
    f.core.mock.mockImplementation(lookup);
    await f.complete(id, "immutable");
    await until(() => lookup.mock.callCount() === 1);
    const replacement = await replaceCleanupBinding(t, f, id);
    probe.release();
    if (matches) {
      await waitForRemovedEndpoint(dirname(endpoint));
      assert.deepEqual(f.diagnostics, []);
    } else {
      await until(() => f.diagnostics.length > 0);
      assert.match(f.diagnostics[0], /task label or terminal address mismatch/);
      await f.runtime.send(id, "continue after mismatch");
      assert.deepEqual(replacement.messages, ["continue after mismatch"]);
      assert.ok((await fs.stat(endpoint)).isSocket());
    }
    const task = f.runtime.get(id);
    assert.ok(task.kind === "child" && task.status === "completed" && task.response === "immutable");
    assert.deepEqual(task.resource, { kind: "terminal", id: "t7", open: !matches });
    assert.equal(lookup.mock.callCount(), 1);
    assert.deepEqual(f.closed, []);
  });

for (const outcome of ["failed close", "confirmed close", "confirmed close after expiry"] as const)
  test(`automatic ${outcome} respects replacement binding authority`, async (t) => {
    const closing = deferred(t);
    const f = await fixture(t);
    const { id } = await workflowChild(f);
    const endpoint = f.bindings.get(id)!.endpoint;
    let clock = 0;
    t.mock.method(performance, "now", () => clock);
    const nativeClose = f.panes.close;
    const close = t.mock.method(f.panes, "close", async (...args: Parameters<typeof nativeClose>) => {
      await closing.gate;
      if (outcome === "failed close") throw new Error("native pane close failed");
      await nativeClose(...args);
    });
    await f.complete(id, "immutable");
    await until(() => close.mock.callCount() === 1);
    const replacement = await replaceCleanupBinding(t, f, id);
    if (outcome === "confirmed close after expiry") clock = 35_000;
    closing.release();
    if (outcome === "failed close") {
      await until(() => f.diagnostics.length > 0);
      await f.runtime.send(id, "continue with the replacement");
      assert.deepEqual(replacement.messages, ["continue with the replacement"]);
      assert.ok(f.diagnostics.some((message) => message.includes(id) && /native pane close failed/.test(message)));
    } else {
      await until(() => f.closed.length === 1);
      await waitForRemovedEndpoint(dirname(endpoint));
      assert.deepEqual(f.diagnostics, []);
    }
    assertCompleted(f.runtime, id, "immutable");
    const task = f.runtime.get(id);
    assert.ok(task.kind === "child");
    assert.equal(task.resource?.open, outcome === "failed close");
    if (outcome === "failed close") assert.ok((await fs.stat(endpoint)).isSocket());
    assert.equal(close.mock.callCount(), 1);
  });

test("an automatic pane close timeout reaches the operator but not task history", async (t) => {
  const reply = deferred(t);
  const f = await fixture(t);
  const { id, child } = await workflowChild(f);
  const endpoint = f.bindings.get(id)!.endpoint;
  t.mock.method(child.ctx, "abort", () => {
    throw new Error("prior abort failure");
  });
  await f.runtime.control(id, "interrupt");
  const paneId = "pane-" + id;
  let clock = 0;
  t.mock.method(performance, "now", () => clock);
  const command = t.mock.fn(async (args: string[], options?: { timeout: number }) => {
    if (args[1] === "process-info")
      return { result: { type: "pane_process_info", process_info: { pane_id: paneId, ...shellForeground } } };
    assert.deepEqual(args, ["pane", "close", paneId]);
    assert.equal(options, undefined, "pane close keeps its ordinary native timeout");
    await reply.gate;
    throw Object.assign(new Error("Command failed"), { killed: true, signal: "SIGTERM", code: null });
  });
  const herdr = new Herdr(command);
  t.mock.method(f.panes, "probeShutdown", herdr.probeShutdown.bind(herdr));
  t.mock.method(f.panes, "close", herdr.close.bind(herdr));
  await f.complete(id, "immutable");
  await until(() => command.mock.callCount() === 2);
  const before = f.runtime.get(id).diagnostic;
  assert.match(before!, /prior abort failure/);
  const history = structuredClone(f.history);
  clock = 35_001;
  reply.release();
  await waitForRemovedEndpoint(dirname(endpoint));
  assert.equal(command.mock.callCount(), 2);
  assert.deepEqual(f.history, history);
  assert.equal(f.diagnostics.length, 1);
  assert.ok(f.diagnostics[0].includes(id));
  assert.match(f.diagnostics[0], /Herdr pane close command timed out/);
  for (const runtime of [f.runtime, f.restore()]) {
    assertCompleted(runtime, id, "immutable");
    const task = runtime.get(id);
    assert.ok(task.kind === "child" && task.resource?.open);
    assert.equal(task.diagnostic, before);
  }
});

test("graceful cleanup reports endpoint cleanup failure without replacing the task outcome", async (t) => {
  const server = captureServer(t),
    nativeClose = Server.prototype.close;
  const f = await fixture(t);
  const { id } = await workflowChild(f);
  const endpoint = dirname(f.bindings.get(id)!.endpoint);
  const dispose = f.runtime.dispose.bind(f.runtime);
  t.mock.method(f.runtime, "dispose", () => dispose().catch(() => {}));
  try {
    failOnceClose(t, "endpoint cleanup failed");
    await f.complete(id, "immutable");
    await until(() => f.diagnostics.length > 0);
    await assert.rejects(dispose(), /endpoint cleanup failed/);
    assertCompleted(f.runtime, id, "immutable");
    const task = f.runtime.get(id);
    assert.ok(task.kind === "child" && task.resource?.open === false);
    assert.deepEqual(f.closed, ["pane-" + id]);
    assert.equal(f.diagnostics.length, 1);
    assert.ok(f.diagnostics[0].includes(id) && f.diagnostics[0].includes("endpoint cleanup failed"));
  } finally {
    await f.runtime.dispose();
    try {
      if (server().listening) await new Promise<void>((resolve) => nativeClose.call(server(), () => resolve()));
    } finally {
      await fs.rm(endpoint, { force: true, recursive: true });
    }
  }
});

for (const result of [
  "confirmed pane close",
  "confirmed terminal exit",
  "recorded terminal exit",
  "probe failure",
] as const)
  test(`retirement joins automatic cleanup without publishing it: ${result}`, async (t) => {
    const nativeReply = deferred(t);
    const recorded = result === "recorded terminal exit";
    const core = result === "confirmed terminal exit" || recorded ? await coreRuntime(t) : undefined;
    const f = core ?? (await fixture(t));
    const { id } = await (core ? coreWorkflowChild(core) : workflowChild(f));
    let lookups = 0;
    if (core)
      core.core.mock.mockImplementation(async (_program, _args, input) => {
        assert.equal(JSON.parse(input).method, "terminal.get");
        if (++lookups === 1) await nativeReply.gate;
        return JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          result: { address: "t7", labels: { "shepard.task": id }, state: "finished" },
        });
      });
    const endpoint = dirname(f.bindings.get(id)!.endpoint);
    const close = f.panes.close;
    const closing = t.mock.method(f.panes, "close", async (...args: Parameters<typeof close>) => {
      if (core) return core.herdr.close(...args);
      await nativeReply.gate;
      await close(...args);
    });
    const probe =
      result === "confirmed pane close"
        ? undefined
        : t.mock.method(f.panes, "probeShutdown", async (...args: Parameters<NativeAdapter["probeShutdown"]>) => {
            if (core) return core.herdr.probeShutdown(...args);
            await nativeReply.gate;
            throw new Error("native process inquiry failed");
          });
    await f.complete(id, "immutable");
    await until(() => (probe ?? closing).mock.callCount() === 1);
    if (recorded) {
      const closed = await f.runtime.control(id, "close");
      assert.ok(closed.kind === "child" && closed.resource?.open === false);
      await waitForRemovedEndpoint(endpoint);
    }
    const history = structuredClone(f.history),
      notices = structuredClone(f.notices);
    let retired = false;
    const retiring = f.runtime.dispose().then(() => {
      retired = true;
    });
    await waitForRemovedEndpoint(endpoint);
    assert.equal(retired, false, "after endpoint teardown, retirement still joins the native command");
    nativeReply.release();
    await retiring;
    assert.deepEqual(f.history, history);
    assert.deepEqual(f.notices, notices);
    const replay = f.restore();
    assertCompleted(replay, id, "immutable");
    const task = replay.get(id);
    assert.ok(task.kind === "child");
    assert.equal(task.resource?.open, !recorded);
    assert.equal(closing.mock.callCount(), result === "confirmed pane close" || recorded ? 1 : 0);
    if (recorded) assert.deepEqual(f.diagnostics, []);
    else {
      assert.equal(f.diagnostics.length, 1);
      assert.ok(f.diagnostics[0].includes(id));
      assert.match(
        f.diagnostics[0],
        result === "probe failure"
          ? /native process inquiry failed/
          : /closure confirmed.*record is stale.*parent retired/,
      );
    }
  });

test("overlapping workflows share two automatic native command slots, not admission or explicit close", async (t) => {
  const heldProbes = [deferred(t), deferred(t), deferred(t)];
  const heldClose = deferred(t);
  const f = await fixture(t, { limit: 1 });
  const probes: string[] = [],
    closes: string[] = [],
    timeouts: number[] = [];
  let active = 0,
    peak = 0,
    clock = 0;
  t.mock.method(performance, "now", () => clock);
  async function track(gate?: Promise<void>) {
    peak = Math.max(peak, ++active);
    try {
      await gate;
    } finally {
      active--;
    }
  }
  t.mock.method(f.panes, "probeShutdown", async (_resource: unknown, taskId: string, timeout: number) => {
    const index = probes.length;
    probes.push(taskId);
    timeouts.push(timeout);
    await track(heldProbes[index]?.gate);
    if (index === 1) throw new Error("native process inquiry failed");
    return true;
  });
  const close = f.panes.close;
  t.mock.method(f.panes, "close", async (...[resource, taskId]: Parameters<typeof close>) => {
    if (probes.includes(taskId)) {
      closes.push(taskId);
      await track(closes.length === 1 ? heldClose.gate : undefined);
    }
    await close(resource, taskId);
  });
  async function finish(name: string) {
    const { id } = await f.workflow(
      `export default async ctx => {
      await Promise.all(['a', 'b'].map(step => ctx.run(step, {agent:'test', prompt:step})));
      return { done: true };
    }`,
      name,
    );
    await until(() => f.runtime.get(id).children.length === 2);
    const children = f.runtime.get(id).children;
    for (const taskId of children) await f.complete(taskId);
    const workflow = await f.settled(id);
    assert.ok(workflow.kind === "workflow" && workflow.status === "completed");
    assert.deepEqual(workflow.result, { done: true });
    return children;
  }
  const first = await finish("first");
  await until(() => probes.length === 2);
  const expiry = new AbortController();
  const nativeTimeout = AbortSignal.timeout;
  t.mock.method(AbortSignal, "timeout", (ms: number) => (ms === 35_000 ? expiry.signal : nativeTimeout(ms)));
  const second = await finish("second");
  for (const id of second) {
    const child = f.children.get(id)!;
    await until(() => child.shutdownRequests() === 1);
    await child.shutdownFinished();
  }
  assert.deepEqual(new Set(probes), new Set(first));
  heldProbes[0].release();
  await until(() => closes.length === 1);
  assert.deepEqual(closes, [probes[0]], "confirming probe keeps its slot through pane close");
  assert.equal(probes.length, 2);
  const { id: direct } = await f.running();
  const explicit = await f.runtime.control(direct, "close");
  assert.ok(explicit.kind === "child" && explicit.resource?.open === false);
  assert.deepEqual(f.closed, ["pane-" + direct]);
  clock = 2000;
  heldProbes[1].release();
  await until(() => probes.length === 3);
  assert.ok(second.includes(probes[2]), "a failed probe returned capacity while a pane close held the other slot");
  assert.deepEqual(timeouts, [35000, 35000, 33000], "waiting for capacity uses the same budget");
  assert.match(f.diagnostics[0], /native process inquiry failed/);
  const waiting = second.find((id) => id !== probes[2])!;
  clock = 35000;
  expiry.abort();
  await until(() => f.diagnostics.some((message) => message.includes(waiting) && /timed out/.test(message)));
  heldProbes[2].release();
  await until(() => f.diagnostics.some((message) => message.includes(probes[2]) && /timed out/.test(message)));
  heldClose.release();
  await until(() => f.closed.length === 2);
  await f.runtime.dispose();
  assert.equal(probes.length, 3, "expiry while queued must not start a probe");
  assert.equal(peak, 2);
  assert.deepEqual(closes, [probes[0]], "an expired observation cannot authorize a close");
  assert.deepEqual(f.closed, ["pane-" + direct, "pane-" + probes[0]]);
});

test("core history replays the tagged resource without rewriting records or projecting pane fields", async (t) => {
  const f = await coreRuntime(t);
  const { id } = await dispatchedCoreChild(f);
  assert.ok(!("resource" in f.history[0]));
  assert.ok(f.history.every((entry) => !("paneId" in entry) && !("paneOpen" in entry)));
  const before = structuredClone(f.history);
  const task = f.restore().get(id);
  assert.deepEqual(f.history, before);
  assert.ok(task.kind === "child" && !("paneId" in task) && !("paneOpen" in task));
  assert.deepEqual(task.resource, { kind: "terminal", id: "t7", open: true });
});

test("core launch waits again when a ready bridge is replaced after observation resolves", async (t) => {
  const f = await coreRuntime(t);
  const id = await f.start("only the replacement can receive this");
  await until(() => f.runtime["live"].get(id)?.binding?.ready === true);
  const original = f.children.get(id)!;
  const binding = f.bindings.get(id)!;
  const assign = t.mock.fn(() => ({}));
  const connectReplacement = () =>
    connect(
      binding,
      {
        assign,
        guidance: () => ({}),
        reply: () => ({}),
        cancelQuestion: () => ({}),
        abort: () => ({}),
        shutdown: () => ({}),
      },
      new AbortController().signal,
    );
  let replacement: Awaited<ReturnType<typeof connect>> | undefined;
  const observe = f.runtime["observe"].bind(f.runtime);
  let observations = 0;
  t.mock.method(
    f.runtime as unknown as { observe: typeof observe },
    "observe",
    async (...args: Parameters<typeof observe>) => {
      const observed = observe(...args);
      if (++observations !== 1) return observed;
      const ready = await observed;
      assert.equal(ready, true);
      // Replace the acknowledged bridge after the real observation resolves but before launch resumes.
      replacement = await connectReplacement();
      t.after(() => replacement?.dispose());
      return ready;
    },
  );
  f.runs.get(id)!.release();
  await until(() => observations === 2);
  assert.ok(replacement);
  assert.equal(f.runtime.get(id).status, "starting");
  assert.deepEqual(original.messages, []);
  assert.equal(assign.mock.callCount(), 0);
  await replacement.rpc.ready({ model: binding.model, cwd: f.host.cwd, sessionFile: "/native/reloaded.jsonl" });
  await f.running(id);
  assert.deepEqual(
    assign.mock.calls.map((call) => call.arguments),
    [[{ prompt: "only the replacement can receive this" }]],
  );
  assert.deepEqual(original.messages, []);
});

for (const mode of [
  "finished",
  "pending",
  "contradictory",
  "permission failure",
  "close",
  "stop then finished",
  "stop, interrupt, then close",
  "retire pending",
  "retire malformed",
] as const)
  test("core native startup preserves verified ownership and never dispatches on " + mode, async (t) => {
    const f = await coreRuntime(t, { permissionFailure: mode === "permission failure" });
    const id = await f.start("never");
    await until(() => f.runs.has(id) && f.children.has(id));
    const run = f.runs.get(id)!;
    let stopping: Promise<unknown> | undefined;
    const retired = mode === "retire pending" || mode === "retire malformed";
    const finished = mode === "finished" || mode === "stop then finished";
    if (finished || mode === "pending" || mode === "contradictory") {
      run.result = {
        state: mode === "contradictory" ? "live" : "finished",
        reason: mode === "pending" ? "spawn_pending" : "exited",
      };
      await until(() => f.runtime["live"].get(id)?.binding?.ready === true);
      if (mode === "stop then finished") await f.runtime.control(id, "stop");
    } else if (mode === "stop, interrupt, then close") {
      await until(() => f.runtime["live"].get(id)?.binding?.ready === true);
      const stopped = await f.runtime.control(id, "stop");
      assert.ok(stopped.status === "stopped" && stopped.cause === "stop");
      const pending = await f.runtime.control(id, "interrupt");
      assert.ok(pending.kind === "child" && pending.pendingControl === "interrupt" && !pending.resource);
      assert.equal(f.children.get(id)!.abortRequests(), 1);
    } else if (mode === "permission failure") {
      const failed = await f.settled(id);
      assert.ok(failed.status === "failed" && /permission initialization failed/.test(failed.error));
    } else {
      let settled = false;
      stopping = (mode === "close" ? f.runtime.control(id, "close") : f.runtime.dispose()).then(() => {
        settled = true;
      });
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.equal(settled, false, "joins the handed-off core launch");
      assert.ok(!("resource" in f.runtime.get(id)));
    }
    if (retired)
      run.result =
        mode === "retire pending"
          ? { state: "finished", reason: "spawn_pending" }
          : { state: "malformed", reason: null };
    const beforeReply = f.history.length;
    run.release();
    await stopping;
    if (retired) {
      assert.ok(f.diagnostics.some((diagnostic) => diagnostic.includes(id) && diagnostic.includes("terminal t7")));
      assert.ok(
        f.diagnostics.some(
          (diagnostic) =>
            diagnostic.includes(id) &&
            (mode === "retire pending" ? /spawn is pending/ : /malformed terminal state/).test(diagnostic),
        ),
      );
      assert.ok(!("resource" in f.runtime.get(id)));
      assert.equal(f.history.length, beforeReply);
    } else {
      await until(() => terminal(f.runtime.get(id)) && "resource" in f.runtime.get(id));
      const task = f.runtime.get(id);
      assert.ok(task.kind === "child");
      const stopped = mode === "close" || mode === "stop then finished" || mode === "stop, interrupt, then close";
      assert.equal(task.status, stopped ? "stopped" : "failed");
      assert.deepEqual(task.resource, { kind: "terminal", id: "t7", open: !finished });
      if (mode === "stop then finished") {
        assert.ok(task.status === "stopped" && task.cause === "stop");
        assert.match(task.diagnostic!, /process termination is not independently confirmed/);
        assert.doesNotMatch(task.diagnostic!, /closure.*unconfirmed/);
        await f.runtime["live"].get(id)!.launching?.catch(() => {});
      }
      if (mode === "stop, interrupt, then close") {
        await f.runtime.control(id, "close");
        for (const closed of [f.runtime.get(id), f.restore().get(id)]) {
          assert.ok(closed.kind === "child" && closed.status === "stopped" && closed.cause === "stop");
          assert.equal(closed.pendingControl, "interrupt");
          assert.equal(closed.activity, "unknown");
          assert.deepEqual(closed.resource, { kind: "terminal", id: "t7", open: false });
          assert.match(closed.diagnostic!, /Pi has not acknowledged.*interrupt/);
          assert.match(closed.diagnostic!, /process termination is not independently confirmed/);
          assert.doesNotMatch(closed.diagnostic!, /closure.*unconfirmed/);
        }
      }
      if (finished) {
        assert.equal(task.connection, "disconnected");
        assert.equal(f.runtime["live"].get(id)?.listener, undefined);
      }
      if (mode === "pending") {
        assert.match(task.status === "failed" ? task.error : "", /spawn is pending/);
        assert.ok(f.runtime["live"].get(id)?.listener, "pending is not confirmed closed");
      }
      if (mode === "contradictory") assert.ok(task.status === "failed" && /malformed terminal state/.test(task.error));
    }
    assert.deepEqual(f.children.get(id)!.messages, []);
    assert.equal(f.core.mock.callCount(), 1);
    assert.deepEqual(f.closed, mode === "stop, interrupt, then close" ? ["t7"] : []);
  });

test("core acquisition uses the publication result without rechecking branch visibility", async (t) => {
  const f = await coreRuntime(t);
  const record = f.host.record,
    visible = f.host.visible;
  let acquired = false;
  t.mock.method(f.host, "record", (entry: TaskRecord, initial: boolean) => {
    const published = record(entry, initial);
    if (published && entry.kind === "child" && entry.resource) {
      acquired = true;
      // Only fail a second synchronous branch lookup in the acquisition callback.
      queueMicrotask(() => {
        acquired = false;
      });
    }
    return published;
  });
  t.mock.method(f.host, "visible", (id: string) => {
    if (acquired) throw new Error("redundant visibility lookup after acquisition");
    return visible(id);
  });
  const { child } = await dispatchedCoreChild(f);
  assert.deepEqual(child.messages, ["core assignment"]);
});

test("core reports pending spawn after accepted completion without dispatching", async (t) => {
  const f = await coreRuntime(t);
  const id = await f.start("never assigned");
  await until(() => f.runtime["live"].get(id)?.binding?.ready === true);
  const child = f.children.get(id)!;
  await child.tool("shepard_complete", { response: "accepted" });
  const run = f.runs.get(id)!;
  run.result = { state: "finished", reason: "spawn_pending" };
  run.release();
  await until(() =>
    f.diagnostics.some((message) => message.includes(id) && /terminal t7.*spawn is pending/.test(message)),
  );
  const task = f.runtime.get(id);
  assert.ok(task.kind === "child" && task.status === "completed");
  assert.equal(task.response, "accepted");
  assert.deepEqual(task.resource, { kind: "terminal", id: "t7", open: true });
  assert.deepEqual(child.messages, []);
  assert.deepEqual(f.closed, []);
});

test("core close coalesces the same task but not recovered tasks on another core with the same address", async (t) => {
  const kill = deferred(t);
  const f = await coreRuntime(t);
  const old = { ...coreHistory("from-core-a"), status: "running" } as const;
  f.history.push(old);
  const { id, child } = await dispatchedCoreChild(f);
  await f.runtime.control(id, "interrupt");
  await f.runtime.control(id, "stop");
  assert.equal(child.abortRequests(), 2, "stop and interrupt remain Pi operations");
  const meta = { address: "t7", state: "live", labels: { "shepard.task": id } };
  const methods: string[] = [];
  const herdr = new Herdr(undefined, { terminal: "t1" }, async (_program, _args, input) => {
    const { method, params } = JSON.parse(input);
    assert.deepEqual(params, { terminal: "t7" });
    methods.push(method);
    if (method === "terminal.kill") await kill.gate;
    return JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      result: { ...meta, state: method === "terminal.kill" ? "finished" : "live" },
    });
  });
  t.mock.method(f.panes, "close", herdr.close.bind(herdr));
  const concurrent = Promise.all([
    f.runtime.control(id, "close"),
    f.runtime.control(id, "close"),
    assert.rejects(f.runtime.control(old.taskId, "close"), /ownership unconfirmed/),
  ]);
  kill.release();
  const [fromB, same] = await concurrent;
  assert.deepEqual(await f.runtime.control(id, "close"), fromB);
  const replayed = f.restore().get(id);
  assert.ok(replayed.kind === "child");
  assert.deepEqual(replayed.resource, { kind: "terminal", id: "t7", open: false });
  assert.deepEqual(methods, ["terminal.get", "terminal.get", "terminal.kill"]);
  const fromA = f.runtime.get(old.taskId);
  assert.ok(fromA.kind === "child" && fromA.status === "stopped");
  assert.deepEqual(fromA.resource, old.resource);
  assert.match(fromA.diagnostic!, /ownership unconfirmed/);
  assert.ok(
    !f.history.some(
      (record) => record.taskId === old.taskId && record.kind === "child" && record.resource?.open === false,
    ),
  );
  for (const closed of [fromB, same]) {
    assert.ok(closed.kind === "child" && closed.status === "stopped" && closed.cause === "close");
    assert.deepEqual(closed.resource, { kind: "terminal", id: "t7", open: false });
  }
  assert.equal(
    f.history.filter((record) => record.taskId === id && record.kind === "child" && record.resource?.open === false)
      .length,
    1,
  );
});

for (const fail of [false, true])
  test("recovered close retains its result across branch navigation, fail=" + fail, async (t) => {
    const held = deferred(t),
      f = await fixture(t);
    const id = "history-only";
    const record = { ...coreHistory(id), status: "completed", response: "keep me" } as const;
    f.history.push(record);
    const failure = new Error("native close failed");
    const close = t.mock.method(f.panes, "close", async () => {
      await held.gate;
      if (fail) throw failure;
    });
    const closing = f.runtime.control(id, "close");
    void closing.catch(() => {});
    await until(() => close.mock.callCount() === 1);
    f.history.pop(); // Switch to a branch without the recovered child's reference.
    held.release();
    await assert.rejects(closing, (error: unknown) => {
      assert.match(errorText(error), /absent from the current branch/);
      if (fail) {
        assert.ok(error instanceof AggregateError);
        assert.equal(error.cause, failure);
      }
      return true;
    });
    assert.equal(f.history.length, 0);
    f.history.push(record);
    const task = f.runtime.get(id);
    assert.ok(task.kind === "child" && task.status === "completed");
    assert.deepEqual(task.resource, { kind: "terminal", id: "t7", open: fail });
    assert.equal(task.response, "keep me");
    assert.match(task.diagnostic!, fail ? /native close failed/ : /^Owned terminal closed/);
  });

for (const [mode, invocations, failure] of [
  ["finished", 1, undefined],
  ["missing", 1, /ownership unconfirmed.*not_found/],
  ["not confirmed", 2, /closure unconfirmed/],
  ["malformed get", 1, /ownership unconfirmed.*malformed terminal state/],
  ["contradictory get", 1, /ownership unconfirmed.*malformed terminal state/],
  ["contradictory kill", 2, /closure unconfirmed.*malformed terminal state/],
  ["malformed kill", 2, /closure unconfirmed.*malformed terminal state/],
  ["pending kill", 2, /closure unconfirmed/],
  ["remote address", 0, /ownership unconfirmed.*invalid local terminal address/],
] as const)
  test("recovered core close: " + mode, async (t) => {
    const f = await fixture(t);
    const address = mode === "remote address" ? "remote/t7" : "t7";
    f.history.push({ ...coreHistory("recovered", address), status: "completed", response: "keep me" });
    const core = t.mock.fn(async (_program, _args, input: string) => {
      const { method, params } = JSON.parse(input);
      assert.deepEqual(params, { terminal: "t7" });
      const kill = method === "terminal.kill";
      let state = kill ? "finished" : "live";
      let reason: unknown = null;
      if (mode === "finished") state = "finished";
      if (mode === "malformed get" || (kill && mode === "malformed kill")) {
        state = "finished";
        reason = { invalid: true };
      }
      if (kill && mode === "pending kill") reason = "spawn_pending";
      if (kill && mode === "not confirmed") state = "live";
      if (mode === (kill ? "contradictory kill" : "contradictory get")) {
        state = "live";
        reason = "exited";
      }
      const reply =
        mode === "missing"
          ? { error: { data: { kind: "not_found" } } }
          : { result: { address: "t7", labels: { "shepard.task": "recovered" }, state, reason } };
      return JSON.stringify({ jsonrpc: "2.0", id: 1, ...reply });
    });
    const herdr = new Herdr(undefined, {}, core);
    t.mock.method(f.panes, "close", herdr.close.bind(herdr));
    const restored = f.restore();
    const closing = restored.control("recovered", "close");
    if (failure) await assert.rejects(closing, failure);
    const task = failure ? restored.get("recovered") : await closing;
    if (failure) assert.match(task.diagnostic!, failure);
    assert.ok(task.kind === "child" && task.status === "completed");
    assert.equal(task.response, "keep me");
    assert.equal(task.sessionId, "native-history");
    assert.deepEqual(task.resource, { kind: "terminal", id: address, open: !!failure });
    assert.equal(core.mock.callCount(), invocations);
  });

test("busy budget exhaustion fails with retained pane/session references and no automatic close", async (t) => {
  const f = await fixture(t);
  let now = 0,
    starts = 0;
  t.mock.method(performance, "now", () => now);
  const timeout = t.mock.method(AbortSignal, "timeout", () => new AbortController().signal);
  const herdr = new Herdr(
    async (args) => {
      if (args[0] === "tab") return { result: { root_pane: { pane_id: "exhausted-pane" } } };
      starts++;
      now += 35000;
      throw busyError({ message: "last native busy cause" });
    },
    { env: "1", pane: "parent:p1", workspace: "parent-workspace" },
  );
  t.mock.method(f.panes, "open", herdr.open.bind(herdr));
  const id = await f.start("never submitted");
  const task = await f.settled(id);
  assert.ok(task.kind === "child" && task.status === "failed");
  assert.match(task.error, /exhausted.*35-second budget.*last native busy cause/);
  assert.deepEqual(task.resource, { kind: "pane", id: "exhausted-pane", open: true });
  assert.ok(task.sessionId);
  assert.equal(starts, 1);
  assert.equal(timeout.mock.callCount(), 0);
  assert.equal(f.children.size, 0);
  assert.deepEqual(f.closed, []);
  await f.runtime.control(id, "close");
  assert.deepEqual(f.closed, ["exhausted-pane"]);
  assert.equal(f.runtime.get(id).status, "failed", "close preserves the first terminal outcome");
});
for (const outcome of ["completed", "stopped"] as const)
  test("late native startup failure preserves " + outcome + " and remains observable", async (t) => {
    const startup = deferred(t),
      f = await fixture(t),
      open = f.panes.open;
    t.mock.method(f.panes, "open", async (...args: Parameters<NativeAdapter["open"]>) => {
      await open(...args);
      await startup.gate;
      throw outcome === "completed" ? Object.create(null) : new Error("owned startup failure");
    });
    const id = await f.start("never assigned");
    await until(() => "sessionFile" in f.runtime.get(id));
    const child = f.children.get(id)!;
    if (outcome === "completed") await child.tool("shepard_complete", { response: "accepted" });
    else await f.runtime.control(id, "stop");
    const before = f.runtime.get(id);
    const visibility = t.mock.method(f.host, "visible", () => false);
    const history = f.history.length;
    startup.release();
    await until(() =>
      f.diagnostics.some(
        (message) =>
          message.includes(id) && message.includes("pane-" + id) && message.includes(f.bindings.get(id)!.sessionId),
      ),
    );
    assert.equal(f.history.length, history);
    assert.deepEqual(child.messages, []);
    assert.deepEqual(f.closed, []);
    visibility.mock.restore();
    const after = f.runtime.get(id);
    assert.equal(after.status, before.status);
    if (after.kind === "child" && after.status === "completed") assert.equal(after.response, "accepted");
    if (after.status === "stopped") assert.equal(after.cause, "stop");
  });
test("unprintable close failure preserves uncertainty and does not prevent IPC cleanup", async (t) => {
  const f = await fixture(t),
    { id, child } = await f.running(),
    failure = Object.defineProperty(new Error(), "message", {
      get() {
        throw new Error("conversion failed");
      },
    });
  const asking = child.tool("shepard_ask", { question: "Close despite diagnostic conversion" });
  void asking.catch(() => {});
  await f.runtime.wait([id], 1000);
  t.mock.method(f.panes, "close", async () => {
    throw failure;
  });
  await assert.rejects(f.runtime.control(id, "close"), /Unprintable error/);
  const task = f.runtime.get(id);
  await assert.rejects(asking);
  assert.throws(() => f.runtime.connection(id));
  await assert.rejects(stat(dirname(f.bindings.get(id)!.endpoint)));
  assert.ok(task.kind === "child" && task.status === "stopped" && task.cause === "close");
  assert.match(task.diagnostic!, /Native close unconfirmed: Unprintable error/);
  assert.equal(task.resource?.open, true);
  assert.equal(task.questions.at(-1)?.state, "cancelled");
});
async function blockedAcquisition(t: test.TestContext) {
  const { gate, release } = deferred(t);
  const f = await fixture(t, { limit: 1 }),
    open = f.panes.open;
  let entered = false,
    finished = false;
  t.mock.method(
    f.panes,
    "open",
    async (input: Parameters<NativeAdapter["open"]>[0], owned: Parameters<NativeAdapter["open"]>[1]) => {
      if (entered) return open(input, owned);
      entered = true;
      try {
        await gate;
        owned({ kind: "pane", id: "late-owned-pane", open: true });
      } finally {
        finished = true;
      }
    },
  );
  return { f, release, entered: () => entered, finished: () => finished };
}
for (const action of ["stop", "close", "dispose"] as const)
  test("late acquisition remains owned during " + action, async (t) => {
    const gate = await blockedAcquisition(t),
      { f } = gate;
    const id = await f.start("must not dispatch");
    await until(gate.entered);
    const before = f.history.length;
    let settled = false,
      knownClose: Promise<TaskDetail> | undefined;
    if (action === "close") {
      let requested = false;
      const record = f.host.record;
      t.mock.method(f.host, "record", (entry: Parameters<typeof record>[0], initial: boolean) => {
        const accepted = record(entry, initial);
        if (!requested && entry.kind === "child" && entry.taskId === id && entry.resource?.id === "late-owned-pane") {
          requested = true;
          assert.equal(settled, false);
          knownClose = f.runtime.control(id, "close");
          void knownClose.catch(() => {});
        }
        return accepted;
      });
    }
    const operation = (action === "dispose" ? f.runtime.dispose() : f.runtime.control(id, action)).then(() => {
      settled = true;
    });
    if (action === "stop") await operation;
    else assert.equal(settled, false);
    if (action !== "dispose") {
      const task = f.runtime.get(id);
      assert.ok(task.status === "stopped" && task.cause === action);
      await f.running();
      assert.equal(f.children.size, 1);
    }
    assert.deepEqual(f.closed, []);
    assert.equal(f.runtime["live"].has(id), true);
    gate.release();
    await operation;
    await until(gate.finished);
    if (action === "close") {
      assert.ok(knownClose);
      await knownClose;
    }
    if (action === "dispose") {
      assert.equal(f.history.length, before);
      assert.ok(!("resource" in f.runtime.get(id)));
      assert.ok(f.diagnostics.some((d) => d.includes(id) && d.includes("late-owned-pane") && d.includes("session")));
    } else {
      await until(() => "resource" in f.runtime.get(id));
      const task = f.runtime.get(id);
      assert.ok(task.kind === "child" && task.status === "stopped" && task.cause === action);
      assert.deepEqual(task.resource, { kind: "pane", id: "late-owned-pane", open: action !== "close" });
      if (action === "close")
        assert.equal(task.diagnostic, "Owned pane closed; process termination is not independently confirmed");
      else assert.match(task.diagnostic ?? "", /unconfirmed/);
    }
    assert.equal(f.runtime["live"].has(id), action === "stop");
    assert.deepEqual(f.closed, action === "close" ? ["late-owned-pane"] : []);
  });
for (const failure of ["branch inspection", "append"] as const)
  test("pane ownership survives failed " + failure + " and remains explicitly closable", async (t) => {
    const gate = await blockedAcquisition(t),
      { f } = gate;
    const id = await f.start("never");
    await until(gate.entered);
    if (failure === "branch inspection") {
      const visible = f.host.visible;
      let first = true;
      t.mock.method(f.host, "visible", (taskId: string) => {
        if (first) {
          first = false;
          throw new Error("branch inspection failed");
        }
        return visible(taskId);
      });
    } else f.failRecording(true);
    gate.release();
    await until(() =>
      f.diagnostics.some((d) => d.includes("recording failed") && d.includes(id) && d.includes("late-owned-pane")),
    );
    const acquired = f.runtime.get(id);
    assert.ok(acquired.kind === "child" && acquired.resource?.id === "late-owned-pane");
    f.failRecording(false);
    const task = await f.runtime.control(id, "close");
    assert.ok(task.kind === "child" && task.status === "stopped");
    assert.deepEqual(task.resource, { kind: "pane", id: "late-owned-pane", open: false });
    assert.deepEqual(f.closed, ["late-owned-pane"]);
  });
test("workflow stop retains a child acquired after cancellation without dispatch or pane closure", async (t) => {
  const gate = await blockedAcquisition(t),
    { f } = gate;
  const { id } = await f.workflow('export default ctx=>ctx.run("child",{agent:"test",prompt:"never"}).then(()=>({}));');
  await until(gate.entered);
  await f.runtime.control(id, "stop");
  const child = f.runtime.get(id).children[0];
  gate.release();
  await until(gate.finished);
  assert.equal(f.runtime.get(id).status, "stopped");
  const task = f.runtime.get(child);
  assert.ok(task.kind === "child" && task.status === "stopped");
  assert.deepEqual(task.resource, { kind: "pane", id: "late-owned-pane", open: true });
  assert.equal(f.children.size, 0);
  assert.deepEqual(f.closed, []);
});
test("resource-less close reports failed IPC cleanup without undoing relinquishment", async (t) => {
  const startup = deferred(t);
  const f = await fixture(t, { limit: 1 });
  const open = f.panes.open;
  let first = true;
  const launching = t.mock.method(f.panes, "open", async (...args: Parameters<typeof open>) => {
    if (!first) return open(...args);
    first = false;
    await startup.gate;
    args[0].signal!.throwIfAborted();
  });
  const id = await f.start("never dispatch");
  await until(() => launching.mock.callCount() === 1);
  const queued = await f.start("after relinquishment");
  assert.equal(f.runtime.get(queued).status, "queued");
  const listener = f.runtime["live"].get(id)!.listener!;
  const disposeListener = listener.dispose;
  const cleanupError = new Error("IPC cleanup failed");
  t.mock.method(listener, "dispose", async () => {
    await disposeListener();
    throw cleanupError;
  });
  const disposeRuntime = f.runtime.dispose.bind(f.runtime);
  t.mock.method(f.runtime, "dispose", () => disposeRuntime().catch(() => {}));
  const closing = f.runtime.control(id, "close");
  void closing.catch(() => {});
  assert.equal(f.runtime.get(id).status, "stopped");
  startup.release();
  await assert.rejects(closing, (error: unknown) => {
    assert.ok(error instanceof AggregateError && error.cause === cleanupError);
    assert.deepEqual(error.errors, [cleanupError]);
    return true;
  });
  const task = f.runtime.get(id);
  assert.ok(task.kind === "child" && task.status === "stopped" && task.cause === "close");
  assert.equal(task.resource, undefined);
  assert.match(task.diagnostic!, /closure and process termination are unconfirmed/);
  assert.ok(f.diagnostics.includes("Shepard endpoint cleanup failed for task " + id + ": IPC cleanup failed"));
  await f.running(queued);
  assert.deepEqual(f.closed, []);
});

test("recovered pane-less starting assignments can be relinquished and release admission", async (t) => {
  const f = await fixture(t, { limit: 1 });
  const recovered = f.restore([
    {
      taskId: "pane-less",
      kind: "child",
      parentSessionId: f.host.sessionId,
      status: "starting",
      agent: "test",
      model: "p/m",
      cwd: f.host.cwd,
      sessionId: "known-native-session",
    },
  ]);
  const { taskId: queued } = await recovered.start("test", "after relinquishment", "Test session");
  assert.equal(recovered.get(queued).status, "queued");
  const task = await recovered.control("pane-less", "close");
  assert.ok(task.status === "stopped" && task.cause === "close");
  assert.ok(!("resource" in task));
  assert.match(task.diagnostic ?? "", /unconfirmed/);
  await until(() => recovered.get(queued).status === "running");
  assert.deepEqual(f.closed, []);
});
for (const outcome of ["timeout", "cancel"] as const)
  test("readiness " + outcome + " is bounded only after native startup commands", async (t) => {
    const gate = await blockedAcquisition(t),
      { f } = gate;
    const deadline = new AbortController();
    const timeout = t.mock.method(AbortSignal, "timeout", (ms: number) => {
      assert.equal(ms, 30_000);
      return deadline.signal;
    });
    const id = await f.start("never");
    await until(gate.entered);
    assert.equal(f.runtime.get(id).status, "starting");
    assert.equal(timeout.mock.callCount(), 0);
    gate.release();
    await until(() => timeout.mock.callCount() === 1);
    assert.equal(f.runtime.get(id).status, "starting");
    if (outcome === "timeout") deadline.abort(new DOMException("Readiness expired", "TimeoutError"));
    else await f.runtime.control(id, "stop");
    const task = await f.settled(id);
    if (outcome === "timeout") {
      assert.ok(task.status === "failed");
      assert.match(
        task.error,
        /Child initialization timed out; inspect known pane\/session and permission integration/,
      );
    } else {
      assert.ok(task.status === "stopped" && task.cause === "stop");
      assert.doesNotMatch(task.diagnostic ?? "", /timed out/);
    }
    assert.ok(task.kind === "child" && task.resource?.id === "late-owned-pane");
    assert.equal(f.children.size, 0);
    assert.deepEqual(f.closed, []);
  });
test("readiness received before native commands finish is accepted without early dispatch", async (t) => {
  const { gate, release } = deferred(t);
  const f = await fixture(t);
  holdStartupReturn(t, f.panes, gate);
  const id = await f.start("after command");
  await until(() => "sessionFile" in f.runtime.get(id));
  assert.equal(f.runtime.get(id).status, "starting");
  assert.deepEqual(f.children.get(id)!.messages, []);
  release();
  const { child } = await f.running(id);
  assert.deepEqual(child.messages, ["after command"]);
});

for (const loss of ["socket", "listener"] as const)
  test("early readiness cannot survive " + loss + " loss during native startup", async (t) => {
    const startup = deferred(t),
      server = captureServer(t),
      f = await fixture(t);
    holdStartupReturn(t, f.panes, startup.gate);
    const id = await f.start("never dispatched");
    await until(() => "sessionFile" in f.runtime.get(id));
    const child = f.children.get(id)!;
    if (loss === "socket") await child.emit("session_shutdown", { reason: "reload" });
    else server().emit("error", new Error("listener lost during startup"));
    await until(() => {
      const task = f.runtime.get(id);
      return task.kind === "child" && task.connection === "disconnected";
    });
    assert.equal(f.runtime.get(id).status, "starting");
    startup.release();
    assert.equal((await f.settled(id)).status, "failed");
    assert.deepEqual(child.messages, []);
    assert.deepEqual(f.closed, []);
  });

test("a bridge fault retains ownership of a later native close through retirement", async (t) => {
  const { gate, release } = deferred(t);
  const server = captureServer(t),
    f = await fixture(t),
    { id } = await f.running();
  server().emit("error", new Error("transport failed"));
  await until(() => {
    const task = f.runtime.get(id);
    return task.kind === "child" && task.connection === "disconnected";
  });
  t.mock.method(f.panes, "close", async () => {
    throw new Error("first native close failed");
  });
  await assert.rejects(f.runtime.control(id, "close"), /first native close failed/);
  assert.match(f.runtime.get(id).diagnostic!, /first native close failed/);
  assert.equal(f.runtime["live"].has(id), false);
  assert.ok(f.runtime.get(id).kind === "child" && "resource" in f.runtime.get(id));
  let entered = false;
  const close = t.mock.method(f.panes, "close", async () => {
    entered = true;
    await gate;
  });
  const closing = f.runtime.control(id, "close");
  void closing.catch(() => {});
  await until(() => entered);
  const before = f.history.length,
    retiring = f.runtime.dispose();
  assert.equal(await Promise.race([retiring.then(() => "settled"), delay(10).then(() => "pending")]), "pending");
  release();
  await assert.rejects(closing, /retired during close/);
  await retiring;
  assert.equal(f.history.length, before);
  assert.equal(close.mock.callCount(), 1);
});

for (const retire of [false, true])
  test("close preserves both native and IPC failures with retirement=" + retire, async (t) => {
    const held = deferred(t),
      server = captureServer(t);
    const nativeClose = Server.prototype.close;
    const f = await fixture(t),
      { id } = await f.running(),
      owner = f.runtime["live"].get(id)!;
    const socketDirectory = owner.listener!.directory;
    const close = t.mock.method(f.panes, "close", async () => {
      await held.gate;
      throw new Error("pane close failed");
    });
    failOnceClose(t, "IPC cleanup failed");
    const closing = f.runtime.control(id, "close");
    void closing.catch(() => {});
    await until(() => close.mock.callCount() === 1);
    const disposal = owner.disposal,
      disposing = retire ? f.runtime.dispose() : undefined;
    void disposing?.catch(() => {});
    held.release();
    try {
      if (disposing)
        await assert.rejects(disposing, (error) => {
          assert.ok(error instanceof AggregateError);
          assert.deepEqual(error.errors.map(errorText).sort(), ["IPC cleanup failed", "pane close failed"]);
          assert.equal(error.cause, error.errors[0]);
          return true;
        });
      await assert.rejects(closing, /pane close failed; IPC cleanup failed/);
      if (disposing) assert.equal(f.runtime.dispose(), disposing);
      assert.equal(f.runtime["live"].get(id), owner);
      assert.equal(owner.disposal, disposal);
      await assert.rejects(disposal!, /IPC cleanup failed/);
      assert.equal(server().listening, true);
    } finally {
      // The rejection was inspected above; teardown observes that same failed operation, never retries it.
      t.mock.method(f.runtime, "dispose", () => (disposing ?? disposal!).catch(() => {}));
      try {
        await new Promise<void>((resolve) => nativeClose.call(server(), () => resolve()));
      } finally {
        await fs.rm(socketDirectory, { recursive: true, force: true });
      }
    }
  });
for (const cause of ["stop", "interrupt"] as const)
  test(cause + " cancels parent questions before a failed native abort without confirming cancellation", async (t) => {
    const f = await fixture(t),
      { id, child } = await f.running();
    const asking = child.tool("shepard_ask", { question: "Pending" });
    void asking.catch(() => {});
    await f.runtime.wait([id], 1000);
    const questionId = f.runtime.get(id).questions[0].questionId;
    t.mock.method(child.ctx, "abort", () => {
      assert.equal(f.runtime.get(id).questions[0].state, "cancelled");
      throw new Error("native abort unconfirmed");
    });
    const task = await f.runtime.control(id, cause);
    assert.ok(task.kind === "child" && task.pendingControl === cause);
    assert.equal(task.status, "running");
    assert.equal(task.activity, "unknown");
    assert.match(task.diagnostic ?? "", /Pi has not acknowledged/);
    assert.match(task.diagnostic ?? "", /abort request failed.*native abort unconfirmed/);
    assert.equal(task.questions[0].state, "cancelled");
    await assert.rejects(f.runtime.reply(id, questionId, "stale"), /Stale/);
    await assert.rejects(asking, /cancel|abort/i);
  });
test("late question registration, reply confirmation, and cancellation cannot reopen exact question outcomes", async (t) => {
  const { gate, release } = deferred(t);
  const f = await fixture(t, { delay: true }),
    id = await f.start("manual child boundary");
  await until(() => f.bindings.has(id));
  let replying = false,
    aborts = 0;
  const cancelled: string[] = [];
  const methods: ChildMethods = {
    assign: () => ({}),
    guidance: () => ({}),
    shutdown: () => ({}),
    abort: () => {
      aborts++;
      return {};
    },
    cancelQuestion: ({ questionId }) => {
      cancelled.push(questionId);
      return {};
    },
    reply: async ({ questionId }) => {
      if (questionId === "second") {
        replying = true;
        await gate;
      }
      return {};
    },
  };
  const peer = await connect(f.bindings.get(id)!, methods, new AbortController().signal);
  t.after(() => peer.dispose());
  await peer.rpc.ready({
    model: "p/m",
    cwd: f.host.cwd,
    sessionFile: "/native/child.jsonl",
  });
  await until(() => f.runtime.get(id).status === "running");
  await peer.rpc.ask({ questionId: "first", question: "Already answered" });
  await f.runtime.reply(id, "first", "accepted");
  await peer.rpc.ask({ questionId: "second", question: "Still pending" });
  await peer.rpc.cancelQuestion({ questionId: "first" });
  assert.deepEqual(
    f.runtime.get(id).questions.map((q) => q.state),
    ["replied", "pending"],
  );
  const response = f.runtime.reply(id, "second", "late acknowledgement");
  void response.catch(() => {});
  await until(() => replying);
  await f.runtime.control(id, "interrupt");
  assert.deepEqual(
    f.runtime.get(id).questions.map((q) => q.state),
    ["replied", "cancelled"],
  );
  assert.deepEqual(cancelled, ["second"]);
  assert.equal(aborts, 1);
  await assert.rejects(
    peer.rpc.ask({ questionId: "late", question: "Delayed registration" }),
    /cancelled during pending native control/,
  );
  release();
  await assert.rejects(response, /cancelled before reply confirmation/);
  await peer.rpc.cancelQuestion({ questionId: "second" });
  const task = f.runtime.get(id);
  assert.ok(task.kind === "child" && task.pendingControl === "interrupt");
  assert.equal(task.status, "running");
  assert.equal(task.activity, "unknown");
  assert.deepEqual(
    task.questions.map((q) => q.state),
    ["replied", "cancelled"],
  );
  assert.equal(task.questions[0].state === "replied" && task.questions[0].reply, "accepted");
  await assert.rejects(f.runtime.reply(id, "first", "stale"), /Stale/);
  await assert.rejects(f.runtime.reply(id, "second", "stale"), /Stale/);
});

for (const outcome of ["completed", "failed", "stopped"] as const)
  test(
    outcome + " before native startup finishes prevents assignment but retains post-task communication",
    async (t) => {
      const { gate, release } = deferred(t);
      const f = await fixture(t);
      holdStartupReturn(t, f.panes, gate);
      const id = await f.start("must not arrive after outcome");
      await until(() => "sessionFile" in f.runtime.get(id));
      const child = f.children.get(id)!;
      if (outcome === "completed")
        await child.tool("shepard_complete", {
          response: "early immutable response",
        });
      else if (outcome === "failed") {
        await child.emit("agent_before_settle", {
          outcome: "error",
          context: {
            contextMessages: [{ role: "assistant", errorMessage: "early native failure" }],
          },
        });
        await child.idle();
      } else await child.emit("agent_settled", { aborted: true });
      await until(() => terminal(f.runtime.get(id)));
      release();
      const result = await child.tool("shepard_progress", {
        message: "retained session",
      });
      assert.equal((result.details as { postTask: boolean }).postTask, true);
      assert.deepEqual(child.messages, []);
      assert.equal(f.runtime.get(id).status, outcome);
      assert.deepEqual(f.closed, []);
      if (outcome === "completed") assertCompleted(f.runtime, id, "early immutable response");
    },
  );
for (const cause of ["stop", "interrupt", "close"] as const)
  test(cause + " cancels an early-startup question before joining native work", async (t) => {
    const { gate, release } = deferred(t);
    const f = await fixture(t);
    holdStartupReturn(t, f.panes, gate);
    const id = await f.start("not yet dispatched");
    await until(() => "sessionFile" in f.runtime.get(id));
    const child = f.children.get(id)!;
    const asking = child.tool("shepard_ask", { question: "early question" });
    void asking.catch(() => {});
    await f.runtime.wait([id], 1000);
    const control = f.runtime.control(id, cause);
    void control.catch(() => {});
    await assert.rejects(asking, /question cancelled|endpoint disconnected/);
    assert.equal(f.runtime.get(id).questions[0].state, "cancelled");
    assert.deepEqual(child.messages, []);
    if (cause === "close") {
      await until(() => f.closed.length === 1);
      assert.deepEqual(f.closed, ["pane-" + id]);
      assert.equal(await Promise.race([control.then(() => "settled"), delay(10).then(() => "pending")]), "pending");
    } else assert.deepEqual(f.closed, []);
    release();
    await control;
    const stopped = f.runtime.get(id);
    assert.ok(stopped.status === "stopped");
    assert.equal(stopped.cause, cause);
    assert.equal(child.abortRequests(), 0);
  });
test("stop cancels a current post-task question without prohibiting later interaction", async (t) => {
  const f = await fixture(t);
  const { id, child } = await f.running();
  await f.complete(id, "accepted");
  const asking = child.tool("shepard_ask", { question: "post-task" });
  void asking.catch(() => {});
  await until(() => f.runtime.get(id).questions.length === 1);
  await f.runtime.control(id, "stop");
  await assert.rejects(asking, /cancelled/);
  assertCompleted(f.runtime, id, "accepted");
  const later = child.tool("shepard_ask", { question: "legitimate later" });
  await until(() => f.runtime.get(id).questions.length === 2);
  await f.runtime.reply(id, f.runtime.get(id).questions[1].questionId, "answer");
  assert.partialDeepStrictEqual((await later).details, { reply: "answer" });
  assert.equal(child.abortRequests(), 0);
});
