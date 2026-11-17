import test from "node:test";
import assert from "node:assert/strict";
import fs, { stat } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { setTimeout as delay } from "node:timers/promises";
import { createConnection, Server } from "node:net";
import { once } from "node:events";
import { dirname } from "node:path";

import { connect, type ChildMethods } from "../src/bridge.ts";
import { Herdr, type PaneAdapter } from "../src/herdr.ts";
import { terminal, errorText, type TaskDetail } from "../src/types.ts";
import { busyError, deferred, failOnceClose, holdStartupReturn, until, captureServer } from "./harness.ts";
import { fixture, assertCompleted } from "./runtime-fixture.ts";

for (const field of ["model", "cwd"])
  test("parent rejects changed ready " + field, async (t) => {
    const f = await fixture(t, { permissionDelay: true }),
      id = await f.runtime.start("test", "never");
    await until(() => f.releasePermission.has(id));
    const child = f.children.get(id)!;
    Object.assign(child.ctx, field === "model" ? { model: { provider: "wrong", id: "model" } } : { cwd: "/wrong-cwd" });
    f.releasePermission.get(id)!();
    const task = await f.settled(id);
    assert.ok(task.status === "failed");
    assert.match(task.error, /Native execution identity differs from configured launch/);
    assert.deepEqual(child.messages, []);
  });
test("abort return and idle snapshots do not confirm preflight cancellation", async (t) => {
  const f = await fixture(t),
    { id, child } = await f.running();
  const task = await f.runtime.control(id, "interrupt");
  assert.equal(child.abortRequests(), 1);
  assert.equal(child.ctx.isIdle(), true);
  assert.ok(task.kind === "child" && task.pendingControl === "interrupt");
  assert.equal(task.status, "running");
  assert.equal(task.activity, "unknown");
  await child.idle();
  await child.tool("shepard_progress", { message: "still unconfirmed" });
  const after = f.runtime.get(id);
  assert.ok(after.kind === "child" && after.pendingControl === "interrupt");
  assert.equal(after.activity, "unknown");
  assert.equal(after.status, "running");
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
  assert.match(pending.diagnostic ?? "", /Native abort requested/);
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
  assert.equal(closed.paneId, "pane-" + id);
  assert.equal(closed.paneOpen, false);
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
  assert.equal(f.runtime.get(id).status, "completed");
  assert.equal(f.closed.length, 1);
});
test("missing parent workspace is reported before bridge allocation", async (t) => {
  const f = await fixture(t);
  const command = t.mock.fn(async () => ({}));
  const herdr = new Herdr(command, { env: "1", pane: "parent:p1" });
  t.mock.method(f.panes, "checkParent", herdr.checkParent.bind(herdr));
  const open = t.mock.method(f.panes, "open", herdr.open.bind(herdr));
  const allocate = t.mock.method(fs, "mkdtemp", async () => {
    throw new Error("bridge directory unavailable");
  });
  syncBuiltinESMExports();
  try {
    const id = await f.runtime.start("test", "never"),
      task = await f.settled(id);
    assert.ok(task.kind === "child" && task.status === "failed");
    assert.match(task.error, /HERDR_WORKSPACE_ID/);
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
  t.mock.method(f.panes, "open", async (input: Parameters<PaneAdapter["open"]>[0]) => {
    directory = dirname(input.binding.endpoint);
    assert.ok((await stat(directory)).isDirectory());
    throw new Error("Herdr refused before pane acquisition");
  });
  const id = await f.runtime.start("test", "never"),
    task = await f.settled(id);
  assert.equal(task.status, "failed");
  assert.ok(!("paneId" in task) && !("paneOpen" in task));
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
  const id = await f.runtime.start("test", "never"),
    task = await f.settled(id);
  assert.ok(task.status === "failed");
  assert.equal(task.error, "causal startup failure");
  assert.deepEqual(f.diagnostics, ["Shepard endpoint cleanup failed: secondary cleanup failure"]);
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
    id = await f.runtime.start("test", "never"),
    task = await f.settled(id);
  assert.equal(task.status, "failed");
  assert.ok(task.kind === "child" && task.paneId && task.sessionId);
  assert.equal(f.children.size, 0);
});
test("stop before startup never dispatches an assignment", async (t) => {
  const f = await fixture(t, { delay: true }),
    id = await f.runtime.start("test", "never");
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
  await child.idle();
  const queued = await f.runtime.start("test", "queued");
  assert.equal(f.runtime.get(queued).status, "queued");
  assert.equal(f.children.size, 1);
  await f.runtime.control(queued, "stop");
  await f.complete(id);
  await f.running();
  assert.equal(f.children.size, 2);
  assert.equal(f.runtime.get(queued).status, "stopped");
});
test("close relinquishes a queued child without creating a pane", async (t) => {
  const f = await fixture(t, { limit: 1 }),
    { id } = await f.running();
  const queued = await f.runtime.start("test", "never");
  assert.equal(f.runtime.get(queued).status, "queued");
  const task = await f.runtime.control(queued, "close");
  assert.ok(task.kind === "child" && task.status === "stopped" && task.cause === "close");
  for (const field of ["paneId", "paneOpen", "diagnostic"]) assert.equal(field in task, false, field);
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
  await assert.rejects(f.runtime.start("test", "not accepted"), /append failed/);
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
  f.history.push({
    ...old,
    taskId: "other-parent-task",
    parentSessionId: "other-parent",
  });
  return {
    f,
    completed,
    active,
    old,
    workflow,
    runtime: f.restore([...f.history, { ...old, parentTaskId: "workflow" }, workflow]),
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
  assert.match(task.diagnostic ?? "", /^Native abort unconfirmed:/);
  const queued = await runtime.start("test", "new work");
  assert.equal(runtime.get(queued).status, "queued");
  assert.equal(f.children.size, 2);
  await runtime.control(active.id, "close");
  assert.equal(runtime.get(active.id).status, "stopped");
  await until(() => runtime.get(queued).status === "running");
});
test("public controls reject hidden references before affecting owned work", async (t) => {
  const f = await fixture(t, { limit: 1 }),
    { id, child } = await f.running(),
    queued = await f.runtime.start("test", "queued");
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
  const queued = await f.runtime.start("test", "after close");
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
  t.mock.method(f.panes, "close", async () => {
    throw new Error("Herdr close unconfirmed");
  });
  await assert.rejects(f.runtime.control(id, "close"), /Herdr close unconfirmed/);
  const task = f.runtime.get(id);
  assert.ok(task.kind === "child" && task.status === "stopped" && task.cause === "close" && task.paneOpen === true);
  assert.match(task.diagnostic!, /not independently confirmed/);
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
    const id = await f.runtime.start("test", "legitimate assignment");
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

test("direct and workflow busy starts share admission but have independent panes, budgets and readiness waits", async (t) => {
  const f = await fixture(t, { limit: 1 }),
    open = f.panes.open,
    inputs = new Map<string, Parameters<PaneAdapter["open"]>[0]>(),
    startup = new Map<string, ReturnType<typeof deferred>>(),
    attempts = new Map<string, number[]>(),
    commands: string[][] = [],
    claims: string[] = [];
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const timeout = t.mock.method(AbortSignal, "timeout", () => new AbortController().signal);
  const herdr = new Herdr(
    async (args, options) => {
      commands.push(args);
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
  );
  t.mock.method(f.panes, "open", (input: Parameters<PaneAdapter["open"]>[0], owned: (id: string) => void) => {
    inputs.set("busy-" + input.binding.taskId, input);
    startup.set(input.binding.taskId, deferred(t));
    return herdr.open(input, (pane) => {
      claims.push(pane);
      owned(pane);
    });
  });
  const direct = await f.runtime.start("test", "direct busy assignment");
  const { id: workflow } = await f.workflow(
    'export default async ctx=>{const child=await ctx.run("one",{agent:"test",prompt:"workflow busy assignment"});return {response:child.response};};',
  );
  await until(() => f.runtime.get(workflow).children.length === 1 && "sessionFile" in f.runtime.get(direct));
  const nested = f.runtime.get(workflow).children[0];
  assert.equal(f.runtime.get(nested).status, "queued");
  assert.equal(timeout.mock.callCount(), 0, "busy startup and an early handshake do not consume readiness time");
  assert.deepEqual(f.children.get(direct)!.messages, []);
  assert.equal(commands.filter((args) => args[0] === "tab").length, 1);
  startup.get(direct)!.release();
  await f.running(direct);
  assert.deepEqual(f.children.get(direct)!.messages, ["direct busy assignment"]);
  assert.equal(timeout.mock.callCount(), 1);
  await f.complete(direct);
  await until(() => "sessionFile" in f.runtime.get(nested));
  assert.equal(f.runtime.get(nested).status, "starting");
  assert.equal(timeout.mock.callCount(), 1);
  assert.deepEqual(f.children.get(nested)!.messages, []);
  startup.get(nested)!.release();
  await f.running(nested);
  assert.deepEqual(f.children.get(nested)!.messages, ["workflow busy assignment"]);
  assert.equal(timeout.mock.callCount(), 2);
  assert.ok(timeout.mock.calls.every((call) => call.arguments[0] === 30000));
  await f.complete(nested);
  assert.equal((await f.settled(workflow)).status, "completed");
  assert.equal(f.runtime.summaries().length, 3, "exactly two assignments and one workflow");
  assert.equal(f.children.size, 2);
  assert.deepEqual(claims, ["busy-" + direct, "busy-" + nested]);
  assert.notEqual(f.bindings.get(direct)!.sessionId, f.bindings.get(nested)!.sessionId);
  assert.deepEqual(
    [...attempts.values()],
    [
      [35000, 25000],
      [35000, 25000],
    ],
  );
  assert.deepEqual(
    commands.filter((args) => args[0] === "tab").map((args) => args.slice(-2)),
    [
      ["--workspace", "parent-workspace"],
      ["--workspace", "parent-workspace"],
    ],
    "both direct and queued workflow tabs target the parent workspace",
  );
  assert.deepEqual(f.closed, []);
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
  const id = await f.runtime.start("test", "never submitted");
  const task = await f.settled(id);
  assert.ok(task.kind === "child" && task.status === "failed");
  assert.match(task.error, /exhausted.*35-second budget.*last native busy cause/);
  assert.equal(task.paneId, "exhausted-pane");
  assert.equal(task.paneOpen, true);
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
    t.mock.method(f.panes, "open", async (...args: Parameters<PaneAdapter["open"]>) => {
      await open(...args);
      await startup.gate;
      throw outcome === "completed" ? Object.create(null) : new Error("owned startup failure");
    });
    const id = await f.runtime.start("test", "never assigned");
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
test("unprintable close failure preserves its cause and does not prevent IPC cleanup", async (t) => {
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
  await assert.rejects(
    f.runtime.control(id, "close"),
    (error) => error instanceof AggregateError && error.errors.includes(failure) && error.cause === failure,
  );
  await assert.rejects(asking);
  assert.throws(() => f.runtime.connection(id));
  await assert.rejects(stat(dirname(f.bindings.get(id)!.endpoint)));
  const task = f.runtime.get(id);
  assert.ok(task.kind === "child" && task.status === "stopped" && task.cause === "close");
  assert.equal(task.questions.at(-1)?.state, "cancelled");
});
async function blockedAcquisition(t: test.TestContext) {
  const { gate, release } = deferred(t);
  const f = await fixture(t, { limit: 1 }),
    open = f.panes.open;
  let entered = false,
    finished = false;
  t.mock.method(f.panes, "open", async (input: Parameters<PaneAdapter["open"]>[0], owned: (id: string) => void) => {
    if (entered) return open(input, owned);
    entered = true;
    try {
      await gate;
      owned("late-owned-pane");
    } finally {
      finished = true;
    }
  });
  return { f, release, entered: () => entered, finished: () => finished };
}
for (const action of ["stop", "close", "dispose"] as const)
  test("late acquisition remains owned during " + action, async (t) => {
    const gate = await blockedAcquisition(t),
      { f } = gate;
    const id = await f.runtime.start("test", "must not dispatch");
    await until(gate.entered);
    const before = f.history.length;
    let settled = false,
      knownClose: Promise<TaskDetail> | undefined;
    if (action === "close") {
      let requested = false;
      const record = f.host.record;
      t.mock.method(f.host, "record", (entry: Parameters<typeof record>[0], initial: boolean) => {
        const accepted = record(entry, initial);
        if (!requested && entry.kind === "child" && entry.taskId === id && entry.paneId === "late-owned-pane") {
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
      assert.ok(!("paneId" in f.runtime.get(id)));
      assert.ok(f.diagnostics.some((d) => d.includes(id) && d.includes("late-owned-pane") && d.includes("session")));
    } else {
      await until(() => "paneId" in f.runtime.get(id));
      const task = f.runtime.get(id);
      assert.ok(task.kind === "child" && task.status === "stopped" && task.cause === action);
      assert.equal(task.paneId, "late-owned-pane");
      assert.equal(task.paneOpen, action !== "close");
      if (action === "close")
        assert.equal(task.diagnostic, "Owned pane closed; process termination is not independently confirmed");
      else assert.match(task.diagnostic ?? "", /unconfirmed/);
    }
    assert.equal(f.runtime["live"].has(id), action === "stop");
    assert.deepEqual(f.closed, action === "close" ? ["late-owned-pane"] : []);
  });
test("pane ownership survives a failed task projection and remains explicitly closable", async (t) => {
  const gate = await blockedAcquisition(t),
    { f } = gate;
  const id = await f.runtime.start("test", "never");
  await until(gate.entered);
  f.failRecording(true);
  gate.release();
  await until(() => f.diagnostics.some((d) => d.includes("recording failed")));
  const acquired = f.runtime.get(id);
  assert.ok(acquired.kind === "child" && acquired.paneId === "late-owned-pane");
  assert.ok(f.diagnostics.some((d) => d.includes(id) && d.includes("late-owned-pane")));
  f.failRecording(false);
  const task = await f.runtime.control(id, "close");
  assert.ok(task.kind === "child" && task.status === "stopped");
  assert.equal(task.paneId, "late-owned-pane");
  assert.equal(task.paneOpen, false);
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
  assert.equal(task.paneId, "late-owned-pane");
  assert.equal(f.children.size, 0);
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
  const queued = await recovered.start("test", "after relinquishment");
  assert.equal(recovered.get(queued).status, "queued");
  const task = await recovered.control("pane-less", "close");
  assert.ok(task.status === "stopped" && task.cause === "close");
  assert.ok(!("paneId" in task) && !("paneOpen" in task));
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
    const id = await f.runtime.start("test", "never");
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
    assert.ok(task.kind === "child" && task.paneId === "late-owned-pane");
    assert.equal(f.children.size, 0);
    assert.deepEqual(f.closed, []);
  });
test("readiness received before native commands finish is accepted without early dispatch", async (t) => {
  const { gate, release } = deferred(t);
  const f = await fixture(t);
  holdStartupReturn(t, f.panes, gate);
  const id = await f.runtime.start("test", "after command");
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
    const id = await f.runtime.start("test", "never dispatched");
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
  assert.equal(f.runtime["live"].has(id), false);
  assert.ok(f.runtime.get(id).kind === "child" && "paneId" in f.runtime.get(id));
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
  await Promise.all([closing, retiring]);
  assert.equal(f.history.length, before);
  assert.equal(close.mock.callCount(), 1);
});

test("disposal surfaces both native close and IPC cleanup failures without retrying disposal", async (t) => {
  const held = deferred(t),
    server = captureServer(t);
  const nativeClose = Server.prototype.close;
  const f = await fixture(t),
    { id } = await f.running(),
    owner = f.runtime["live"].get(id)!;
  const close = t.mock.method(f.panes, "close", async () => {
    await held.gate;
    throw new Error("pane close failed");
  });
  failOnceClose(t, "IPC cleanup failed");
  const closing = f.runtime.control(id, "close");
  void closing.catch(() => {});
  await until(() => close.mock.callCount() === 1);
  const disposal = owner.disposal,
    disposing = f.runtime.dispose();
  void disposing.catch(() => {});
  held.release();
  try {
    await assert.rejects(disposing, (error) => {
      assert.ok(error instanceof AggregateError);
      assert.deepEqual(error.errors.map(errorText).sort(), ["IPC cleanup failed", "pane close failed"]);
      assert.equal(error.cause, error.errors[0]);
      return true;
    });
    await assert.rejects(closing, /pane close failed; IPC cleanup failed/);
    assert.equal(f.runtime.dispose(), disposing);
    assert.equal(f.runtime["live"].get(id), owner);
    assert.equal(owner.disposal, disposal);
    await assert.rejects(disposal!, /IPC cleanup failed/);
    assert.equal(server().listening, true);
  } finally {
    // The rejection was inspected above; teardown observes that same failed operation, never retries it.
    t.mock.method(f.runtime, "dispose", () => disposing.catch(() => {}));
    await new Promise<void>((resolve) => nativeClose.call(server(), () => resolve()));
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
    assert.match(task.diagnostic ?? "", /Native abort unconfirmed/);
    assert.equal(task.questions[0].state, "cancelled");
    await assert.rejects(f.runtime.reply(id, questionId, "stale"), /Stale/);
    await assert.rejects(asking, /cancel|abort/i);
  });
test("late question registration, reply confirmation, and cancellation cannot reopen exact question outcomes", async (t) => {
  const { gate, release } = deferred(t);
  const f = await fixture(t, { delay: true }),
    id = await f.runtime.start("test", "manual child boundary");
  await until(() => f.bindings.has(id));
  let replying = false,
    aborts = 0;
  const cancelled: string[] = [];
  const methods: ChildMethods = {
    assign: () => ({}),
    guidance: () => ({}),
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
      const id = await f.runtime.start("test", "must not arrive after outcome");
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
    const id = await f.runtime.start("test", "not yet dispatched");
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
