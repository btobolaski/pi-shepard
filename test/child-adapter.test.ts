import test from "node:test";
import assert from "node:assert/strict";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { childExtension } from "../src/child.ts";
import { listen, connect, socketRpc, type Channel, type ChildMethods, type ParentMethods } from "../src/bridge.ts";
import { protocolTools } from "../src/herdr.ts";
import { terminal } from "../src/types.ts";
import { deferred, fakePi, holdStartupReturn, fakePermissions, until, binding as identity } from "./harness.ts";
import { assertCompleted, fixture } from "./runtime-fixture.ts";

for (const fault of ["mode", "session", "provider", "model", "missing-model", "auth"])
  test("child rejects native " + fault, async (t) => {
    const f = await fixture(t, { delay: true }),
      id = await f.runtime.start("test", "never");
    await until(() => f.children.has(id));
    const child = f.children.get(id)!;
    if (fault === "mode") Object.assign(child.ctx, { mode: "rpc" });
    else if (fault === "session") Object.assign(child.ctx.sessionManager, { getSessionId: () => "wrong" });
    else if (fault === "auth")
      Object.assign(child.ctx.modelRegistry, {
        hasConfiguredAuth: () => false,
      });
    else
      Object.assign(child.ctx, {
        model:
          fault === "missing-model"
            ? undefined
            : {
                provider: fault === "provider" ? "wrong" : "p",
                id: fault === "model" ? "wrong" : "m",
              },
      });
    await child.emit("session_start");
    await until(() => child.diagnostics.length > 0);
    assert.match(
      child.diagnostics[0],
      fault === "mode"
        ? /require native interactive Pi/
        : fault === "session"
          ? /session identity does not match/
          : /Configured model unavailable or native model differs/,
    );
    assert.deepEqual(child.messages, []);
  });
for (const operation of ["hello", "initializing", "ready"] as const)
  test(`reload cancels pending ${operation} without reporting through a retired context`, async (t) => {
    const { gate, release } = deferred(t);
    let parent!: Channel<ChildMethods>,
      entered = false,
      retiredAccesses = 0;
    const reported: unknown[] = [];
    const methods: Partial<ParentMethods> = {
      hello: () => ({}),
      initializing: () => ({}),
      ready: () => ({}),
      activity: () => ({}),
      startupError: (input) => {
        reported.push(input);
        return {};
      },
    };
    methods[operation] = async () => {
      entered = true;
      await gate;
      return {};
    };
    const listener = await listen(
      (socket) => {
        parent = socketRpc<ChildMethods>(socket, methods);
      },
      () => {},
    );
    t.after(async () => {
      parent?.dispose();
      await listener.dispose();
    });
    const binding = { ...identity, endpoint: listener.path },
      child = fakePi(binding),
      permissions = fakePermissions(binding),
      notify = t.mock.method(child.ctx.ui, "notify");
    childExtension(child.pi, binding, async () => permissions.provider);
    t.after(() => child.emit("session_shutdown", { reason: "reload" }));
    await child.emit("session_start");
    await until(() => entered);
    // Retire synchronously, then invalidate context before detached rejection callbacks run.
    const shutdown = child.emit("session_shutdown", { reason: "reload" });
    Object.defineProperty(child.ctx, "ui", {
      get() {
        retiredAccesses++;
        throw new Error("Retired native context");
      },
    });
    await shutdown;
    await until(() => parent.rpc.$closed);
    release();
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(retiredAccesses, 0);
    assert.equal(notify.mock.callCount(), 0);
    assert.deepEqual(reported, []);
    assert.deepEqual(child.diagnostics, []);
  });
test("permission readiness consumes the actual available model", async (t) => {
  const f = await fixture(t, { permissionDelay: true }),
    id = await f.runtime.start("test", "never");
  await until(() => f.releasePermission.has(id));
  const child = f.children.get(id)!;
  Object.assign(child.ctx, { model: undefined });
  f.releasePermission.get(id)!();
  const task = await f.settled(id);
  assert.ok(task.status === "failed");
  assert.match(task.error, /Configured model unavailable at permission readiness/);
  assert.deepEqual(child.messages, []);
});
test("assignment follows the bound native configuration", async (t) => {
  const f = await fixture(t),
    { id, child } = await f.running();
  assert.deepEqual(child.messages, ["assigned prompt"]);
  const identity = f.permissions.get(id)!.identities[0] as Record<string, unknown>;
  assert.equal(identity.parentSessionId, "parent");
  assert.equal(identity.childCwd, process.cwd());
  const task = f.runtime.get(id);
  assert.ok(task.kind === "child");
  assert.deepEqual(task.resource, { kind: "pane", id: "pane-" + id, open: true });
  assert.ok(!("paneId" in task) && !("paneOpen" in task));
});
test("native shutdown leaves completion acknowledgement and pending replies intact until settlement", async (t) => {
  const f = await fixture(t),
    { id, child } = await f.running();
  await child.emit("agent_start");
  const asking = child.tool("shepard_ask", { question: "pending reply" });
  void asking.catch(() => {});
  await until(() => f.runtime.get(id).questions.length === 1);
  await f.runtime.connection(id).shutdown({});
  assert.equal(child.shutdownRequests(), 1);
  assert.equal(child.shutdownFinished(), undefined);
  const completed = await f.complete(id, "immutable");
  assert.equal(completed.terminate, true);
  const questionId = f.runtime.get(id).questions[0].questionId;
  await f.runtime.reply(id, questionId, "reply before settlement");
  assert.deepEqual((await asking).details, {
    taskId: id,
    questionId,
    reply: "reply before settlement",
    postTask: false,
  });
  await child.emit("agent_settled");
  await child.shutdownFinished();
  await until(() => {
    const task = f.runtime.get(id);
    return task.kind === "child" && task.connection === "disconnected";
  });
  assertCompleted(f.runtime, id, "immutable");
  assert.equal(child.abortRequests(), 0);
  const task = f.runtime.get(id);
  assert.ok(task.kind === "child" && task.resource?.open);
});

test("native API handoff does not prove acceptance or execution", async (t) => {
  const f = await fixture(t),
    { id, child } = await f.running();
  assert.equal(child.ctx.isIdle(), true);
  assert.equal(f.runtime.get(id).activity, "unknown");
  assert.deepEqual(await f.runtime.send(id, "preflight guidance"), {
    taskId: id,
    submitted: true,
  });
  assert.deepEqual(child.messages, ["assigned prompt", "preflight guidance"]);
  assert.equal(child.ctx.isIdle(), true);
  assert.equal(f.runtime.get(id).activity, "unknown");
  await child.emit("agent_start");
  await until(() => f.runtime.get(id).activity === "working");
});
const boundary = {
  outcome: "completed",
  entries: [{ type: "custom", customType: "earlier-handler" }],
  continue: false,
  context: { contextMessages: [{ role: "assistant", content: "Finished" }], pendingMessages: [], canContinue: false },
};
function beforeSettle(child: ReturnType<typeof fakePi>) {
  return child.emit("agent_before_settle", boundary);
}
async function expectReminder(child: ReturnType<typeof fakePi>) {
  const [result] = await beforeSettle(child);
  assert.partialDeepStrictEqual(result, {
    continue: true,
    entries: [...boundary.entries, { type: "custom_message", display: true }],
  });
  const { entries } = result as { entries: { content: string }[] };
  assert.equal(entries.length, 2);
  assert.ok(entries[1].content.split(/\W+/).includes(child.tools.get("shepard_complete")!.name));
}
test("three reminders leave an idle unfinished assignment holding its slot", async (t) => {
  const f = await fixture(t, { limit: 1 }),
    { id, child } = await f.running();
  for (let attempt = 0; attempt < 3; attempt++) {
    await child.emit("agent_start");
    await expectReminder(child);
  }
  assert.deepEqual(await beforeSettle(child), [undefined]);
  await child.idle();
  await until(() => f.runtime.get(id).activity === "idle");
  assert.equal(f.runtime.get(id).status, "running");
  const queued = await f.runtime.start("test", "next");
  assert.equal(f.runtime.get(queued).status, "queued");
  await f.runtime.send(id, "manual follow-up");
  await child.emit("agent_start");
  assert.deepEqual(await beforeSettle(child), [undefined]);
  await f.complete(id, "manual result");
  assertCompleted(f.runtime, id, "manual result");
  await f.running(queued);
});
for (const duringRetries of [false, true])
  test(`acknowledged completion stops reminders; during retries=${duringRetries}`, async (t) => {
    const f = await fixture(t),
      { id, child } = await f.running();
    if (duringRetries) await expectReminder(child);
    await f.complete(id, "only result");
    assert.deepEqual(await beforeSettle(child), [undefined]);
    await child.idle();
    await f.runtime.send(id, "follow-up");
    await child.emit("agent_start");
    assert.deepEqual(await beforeSettle(child), [undefined]);
    assertCompleted(f.runtime, id, "only result");
  });
test("a completion acknowledged after the tool caller cancels still disarms reminders", async (t) => {
  const ready = deferred(t),
    entered = deferred(t),
    pending = deferred(t);
  let parent!: Channel<ChildMethods>;
  const listener = await listen((socket) => {
    parent = socketRpc(socket, {
      hello: () => ({}),
      initializing: () => ({}),
      ready: ready.release,
      activity: () => ({}),
      progress: () => ({}),
      complete: async () => {
        entered.release();
        await pending.gate;
        return { status: "completed" };
      },
    });
  }, assert.fail);
  t.after(async () => {
    parent?.dispose();
    await listener.dispose();
  });
  const binding = { ...identity, endpoint: listener.path },
    child = fakePi(binding);
  childExtension(child.pi, binding, async () => fakePermissions(binding).provider);
  await child.emit("session_start");
  await ready.gate;
  await parent.rpc.assign({ prompt: "finish" });
  const controller = new AbortController();
  const completing = child.tool("shepard_complete", { response: "done" }, controller.signal);
  await entered.gate;
  controller.abort();
  await assert.rejects(completing, /wait cancelled/);
  await expectReminder(child); // Cancellation of the wait is not acknowledgement.
  pending.release();
  await child.tool("shepard_progress", { message: "after completion acknowledgement" });
  assert.deepEqual(await beforeSettle(child), [undefined]);
});
test("other continuation and rejected completion preserve the remaining budget", async (t) => {
  const f = await fixture(t),
    { id, child } = await f.running();
  await expectReminder(child);
  for (const event of [
    { ...boundary, continue: true },
    { ...boundary, outcome: "error", continue: true },
    { ...boundary, context: { ...boundary.context, pendingMessages: [{ role: "custom", content: "passive note" }] } },
    { ...boundary, context: { ...boundary.context, pendingMessages: [{ role: "user", content: "queued" }] } },
  ])
    assert.deepEqual(await child.emit("agent_before_settle", event), [undefined]);
  f.failRecording(true);
  await assert.rejects(f.complete(id), /native append failed/);
  f.failRecording(false);
  assert.equal(f.runtime.get(id).status, "running");
  await expectReminder(child);
  await expectReminder(child);
  assert.deepEqual(await beforeSettle(child), [undefined]);
});
for (const observed of ["parent request", "aborted signal"])
  test("no reminder after an observed " + observed, async (t) => {
    const f = await fixture(t),
      { id, child } = await f.running();
    await child.emit("agent_start");
    if (observed === "parent request") await f.runtime.control(id, "interrupt");
    else Object.assign(child.ctx, { signal: AbortSignal.abort() });
    assert.deepEqual(await beforeSettle(child), [undefined]);
    assert.equal(f.runtime.get(id).status, "running"); // Only Pi's settled event confirms interruption.
    await child.emit("agent_settled", { aborted: true });
    await until(() => f.runtime.get(id).status === "stopped");
  });
test("an abort after Shepard returns a draft stops future reminders", async (t) => {
  const f = await fixture(t),
    { id, child } = await f.running();
  await expectReminder(child);
  await child.emit("agent_settled", { aborted: true });
  await until(() => f.runtime.get(id).status === "stopped");
  assert.deepEqual(await beforeSettle(child), [undefined]);
});
test("an unconfirmed abort leaves reminders available", async (t) => {
  const f = await fixture(t),
    { id, child } = await f.running();
  t.mock.method(child.ctx, "abort", () => {
    throw new Error("abort not delivered");
  });
  const task = await f.runtime.control(id, "interrupt");
  assert.equal(task.status, "running");
  assert.match(task.diagnostic ?? "", /abort not delivered/);
  await expectReminder(child);
});
test("observed parent disconnect disables reminders", async (t) => {
  const f = await fixture(t),
    { child } = await f.running();
  await expectReminder(child);
  await f.runtime.dispose();
  await assert.rejects(child.tool("shepard_progress", { message: "lost" }), /disconnect|initialized/);
  assert.deepEqual(await beforeSettle(child), [undefined]);
});
test("manual compaction success observes idle without settling the assignment", async (t) => {
  const f = await fixture(t),
    { id, child } = await f.running();
  await child.emit("session_before_compact", { reason: "manual" });
  await until(() => f.runtime.get(id).activity === "working");
  await child.emit("session_compact", { reason: "manual" });
  await until(() => f.runtime.get(id).activity === "idle");
  assert.equal(f.runtime.get(id).status, "running");
});
for (const [errorMessage, expected] of [
  ["manual compaction error", "manual compaction error"],
  ["", ""],
  [undefined, "Native Pi compaction failed"],
])
  test("manual compaction failure preserves diagnostic " + JSON.stringify(errorMessage), async (t) => {
    const f = await fixture(t),
      { id, child } = await f.running();
    await child.emit("session_before_compact", { reason: "manual" });
    await child.emit("session_compact_failed", {
      reason: "manual",
      aborted: false,
      willRetry: false,
      errorMessage,
    });
    const task = await f.settled(id);
    assert.ok(task.status === "failed");
    assert.equal(task.error, expected);
    assert.deepEqual(await beforeSettle(child), [undefined]);
  });
test("automatic compaction retry and success do not settle the active agent run", async (t) => {
  const f = await fixture(t),
    { id, child } = await f.running();
  await child.emit("agent_start");
  await child.emit("session_before_compact", { reason: "threshold" });
  await child.emit("session_compact_failed", {
    reason: "threshold",
    aborted: false,
    willRetry: true,
    errorMessage: "retrying",
  });
  await child.tool("shepard_progress", {
    message: "ordered after automatic failure",
  });
  assert.equal(f.runtime.get(id).status, "running");
  assert.equal(f.runtime.get(id).activity, "working");
  await child.emit("session_before_compact", { reason: "threshold" });
  await child.emit("session_compact", { reason: "threshold" });
  await child.tool("shepard_progress", {
    message: "ordered after automatic success",
  });
  assert.equal(f.runtime.get(id).activity, "working");
  assert.equal(f.runtime.get(id).status, "running");
});
test("manual compaction cancellation confirms control without agent_settled", async (t) => {
  const f = await fixture(t),
    { id, child } = await f.running();
  await child.emit("session_before_compact", { reason: "manual" });
  await until(() => f.runtime.get(id).activity === "working");
  const pending = await f.runtime.control(id, "stop");
  assert.ok(pending.kind === "child" && pending.pendingControl === "stop");
  assert.equal(pending.status, "running");
  assert.equal(pending.activity, "unknown");
  assert.equal(child.abortRequests(), 1);
  await child.emit("session_compact_failed", {
    reason: "manual",
    aborted: true,
    willRetry: false,
  });
  await until(() => terminal(f.runtime.get(id)));
  const task = f.runtime.get(id);
  assert.ok(task.status === "stopped" && task.cause === "stop");
  assert.ok(!("pendingControl" in task));
  assert.deepEqual(f.closed, []);
  assert.deepEqual(await beforeSettle(child), [undefined]);
});
test("idle and permission activity do not establish outcomes", async (t) => {
  const f = await fixture(t),
    { id, child } = await f.running();
  await child.idle();
  await until(() => f.runtime.get(id).activity === "idle");
  assert.equal(f.runtime.get(id).status, "running");
  f.permissions.get(id)!.wait(true);
  await until(() => f.runtime.get(id).activity === "waiting_for_permission");
  f.permissions.get(id)!.wait(false);
  await child.tool("shepard_progress", { message: "progress" });
  assert.equal(f.notices.at(-1)!.trigger, false);
});
test("observed native exit never supplies a successful result", async (t) => {
  const f = await fixture(t),
    { id, child } = await f.running();
  await child.emit("session_shutdown", { reason: "quit" });
  await until(() => terminal(f.runtime.get(id)));
  assert.equal(f.runtime.get(id).status, "failed");
});
test("permission readiness delays assignment without changing native selection", async (t) => {
  const f = await fixture(t, { delay: true, permissionDelay: true }),
    id = await f.runtime.start("test", "after readiness");
  await until(() => f.children.has(id));
  const child = f.children.get(id)!,
    selection = child.loadout(),
    reads = t.mock.method(child.pi, "getActiveTools"),
    writes = t.mock.method(child.pi, "setActiveTools");
  await child.emit("session_start");
  await until(() => f.releasePermission.has(id));
  assert.deepEqual(child.messages, []);
  assert.deepEqual(await beforeSettle(child), [undefined]);
  assert.equal(child.loadout(), selection);
  f.releasePermission.get(id)!();
  await f.running(id);
  assert.deepEqual(child.messages, ["after readiness"]);
  assert.equal(child.loadout(), selection);
  assert.equal(reads.mock.callCount(), 0);
  assert.equal(writes.mock.callCount(), 0);
});
test("permission activation failure prevents assignment", async (t) => {
  const f = await fixture(t, { permissionFailure: true }),
    id = await f.runtime.start("test", "never"),
    task = await f.settled(id);
  assert.ok(task.status === "failed");
  assert.match(task.error, /documented permission initialization failed/);
  assert.deepEqual(f.children.get(id)!.messages, []);
});
test("repeated reload during pending readiness leaves native selection and fresh bindings alone", async (t) => {
  const f = await fixture(t),
    { id, child } = await f.running(),
    binding = f.bindings.get(id)!;
  await child.emit("session_shutdown", { reason: "reload" });
  for (const reload of [true, true, false]) {
    await until(() => {
      const task = f.runtime.get(id);
      return task.kind === "child" && task.connection === "disconnected";
    });
    const replacement = fakePi(binding),
      permissions = fakePermissions(binding),
      connect = permissions.service.connectDelegation;
    let release!: () => void;
    const connecting = t.mock.method(
      permissions.service,
      "connectDelegation",
      async (...args: Parameters<typeof connect>) => {
        const ack = await connect(...args);
        const pending = deferred(t);
        release = pending.release;
        await pending.gate;
        return ack;
      },
    );
    const subscribed = t.mock.method(permissions.service, "subscribeDelegatedWaits"),
      selection = ["grep", ...protocolTools];
    replacement.pi.setActiveTools(selection);
    const reads = t.mock.method(replacement.pi, "getActiveTools"),
      writes = t.mock.method(replacement.pi, "setActiveTools");
    childExtension(replacement.pi, binding, async () => permissions.provider);
    f.children.set(id, replacement);
    await replacement.emit("session_start");
    await until(() => !!release);
    assert.equal(permissions.identities.length, 1);
    assert.partialDeepStrictEqual(permissions.identities, [
      {
        parentSessionId: binding.parentSessionId,
        childSessionId: binding.sessionId,
        agentName: binding.agentName,
        childCwd: replacement.ctx.cwd,
      },
    ]);
    assert.equal(replacement.loadout(), selection);
    assert.deepEqual(replacement.messages, []);
    if (reload) await replacement.emit("session_shutdown", { reason: "reload" });
    release();
    await connecting.mock.calls[0].result;
    if (reload) assert.equal(subscribed.mock.callCount(), 0);
    else await until(() => subscribed.mock.callCount() === 1);
    assert.equal(replacement.loadout(), selection);
    assert.equal(reads.mock.callCount(), 0);
    assert.equal(writes.mock.callCount(), 0);
    assert.deepEqual(replacement.messages, []);
    assert.equal(f.runtime.get(id).status, "running");
    assert.deepEqual(await beforeSettle(replacement), [undefined]);
  }
});
test("a continued native error does not fail the task", async (t) => {
  const f = await fixture(t),
    { id, child } = await f.running();
  await child.emit("agent_end", {
    messages: [{ role: "assistant", stopReason: "error", errorMessage: "transient" }],
  });
  assert.deepEqual(await child.emit("agent_before_settle", { ...boundary, outcome: "error", continue: true }), [
    undefined,
  ]);
  await child.emit("agent_start");
  await expectReminder(child);
  await child.idle();
  await child.tool("shepard_progress", { message: "after continuation" });
  assert.equal(f.runtime.get(id).status, "running");
});
for (const detail of ["retained", "empty", "omitted at turn end", "omitted before settlement", "no current entry"])
  test("terminal failure uses the current projected detail: " + detail, async (t) => {
    const f = await fixture(t),
      { id, child } = await f.running();
    const session = SessionManager.inMemory();
    Object.assign(child.ctx, { sessionManager: session });
    async function failedTurn(errorMessage: string, omit = false) {
      const tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
      const message = {
        role: "assistant",
        stopReason: "error",
        errorMessage,
        content: [],
        timestamp: Date.now(),
        model: "m",
        provider: "p",
        api: "openai-responses",
        usage: { ...tokens, totalTokens: 0, cost: { ...tokens, total: 0 } },
      } satisfies Parameters<SessionManager["appendMessage"]>[0];
      const messageEntryId = session.appendMessage(message);
      await child.emit("turn_end", { outcome: "error", messageEntryId, message });
      if (omit) session.appendContextEdit(messageEntryId, null);
      await child.emit("agent_end", { messages: [message] });
      return messageEntryId;
    }
    await failedTurn("older failure");
    await child.emit("agent_start");
    const reason = detail === "empty" ? "" : "CURRENT-RAW-ERROR";
    const entry =
      detail === "no current entry" ? undefined : await failedTurn(reason, detail === "omitted at turn end");
    session.appendCustomMessageEntry("note", "unrelated", false);
    const projection = session.buildSessionProjection();
    assert.deepEqual(
      await child.emit("agent_before_settle", {
        ...boundary,
        outcome: "error",
        context: { ...boundary.context, contextEntries: projection.entries, contextMessages: projection.messages },
      }),
      [undefined],
    );
    if (detail === "omitted before settlement") session.appendContextEdit(entry!, null);
    await child.idle();
    await until(() => terminal(f.runtime.get(id)));
    const task = f.runtime.get(id);
    assert.ok(task.status === "failed");
    assert.equal(
      task.error,
      detail === "retained" || detail === "empty"
        ? reason
        : "Native Pi execution settled with an error; inspect the child session",
    );
    assert.deepEqual(await beforeSettle(child), [undefined]);
  });
for (const next of ["manual turn after settlement", "another handler continues"])
  test("provider abort: " + next, async (t) => {
    const f = await fixture(t),
      { id, child } = await f.running();
    await child.emit("agent_start");
    assert.deepEqual(await child.emit("agent_before_settle", { ...boundary, outcome: "aborted" }), [undefined]);
    if (next === "manual turn after settlement") await child.emit("agent_settled", { aborted: false });
    await child.tool("shepard_progress", { message: "after provider abort" });
    assert.equal(f.runtime.get(id).status, "running"); // No session interrupt was confirmed.
    await child.emit("agent_start");
    if (next === "manual turn after settlement") assert.deepEqual(await beforeSettle(child), [undefined]);
    else await expectReminder(child);
  });
test("native user abort records interrupt", async (t) => {
  const f = await fixture(t),
    { id, child } = await f.running();
  assert.deepEqual(await child.emit("agent_before_settle", { ...boundary, outcome: "aborted" }), [undefined]);
  await child.emit("agent_settled", { aborted: true });
  assert.deepEqual(await beforeSettle(child), [undefined]);
  await until(() => terminal(f.runtime.get(id)));
  const task = f.runtime.get(id);
  assert.ok(task.status === "stopped" && task.cause === "interrupt");
});

for (const cancellation of ["caller", "parent"] as const)
  test(
    "question " + cancellation + " cancellation releases a delayed registration without cancelling its RPC",
    async (t) => {
      const { gate, release } = deferred(t);
      let parent!: Channel<ChildMethods>,
        ready = false,
        questionId = "";
      const cancelled: string[] = [];
      const methods: ParentMethods = {
        hello: () => ({}),
        initializing: () => ({}),
        ready: () => {
          ready = true;
          return {};
        },
        startupError: () => ({}),
        activity: () => ({}),
        progress: () => ({}),
        complete: () => ({}),
        failure: () => ({}),
        interrupted: () => ({}),
        exiting: () => ({}),
        ask: async (input) => {
          questionId = input.questionId;
          await gate;
          return { taskId: identity.taskId, postTask: false };
        },
        cancelQuestion: (input) => {
          cancelled.push(input.questionId);
          return {};
        },
      };
      const listener = await listen(
        (socket) => {
          parent = socketRpc<ChildMethods>(socket, methods);
        },
        () => {},
      );
      t.after(async () => {
        parent?.dispose();
        await listener.dispose();
      });
      const binding = { ...identity, endpoint: listener.path },
        child = fakePi(binding),
        permissions = fakePermissions(binding);
      childExtension(child.pi, binding, async () => permissions.provider);
      t.after(() => child.emit("session_shutdown", { reason: "reload" }));
      await child.emit("session_start");
      await until(() => ready);
      const controller = new AbortController();
      const asking = child.tool("shepard_ask", { question: "Delayed registration" }, controller.signal);
      void asking.catch(() => {});
      await until(() => !!questionId);
      if (cancellation === "caller") controller.abort();
      else await parent.rpc.cancelQuestion({ questionId });
      await assert.rejects(asking, /question cancelled/);
      assert.deepEqual(cancelled, []);
      assert.equal(child.abortRequests(), 0);
      release();
      await until(() => cancelled.length === 1);
      assert.deepEqual(cancelled, [questionId]);
      assert.equal(parent.rpc.$closed, false);
    },
  );
test("bound native identity changes are refused while same-session reload remains available", async (t) => {
  const f = await fixture(t);
  const { child } = await f.running();
  for (const [event, input] of [
    ["session_before_switch", { reason: "new" }],
    ["session_before_switch", { reason: "resume", targetSessionFile: "/other/session.jsonl" }],
    ["session_before_fork", { entryId: "entry", position: "at" }],
  ] as const) {
    const before = child.diagnostics.length;
    assert.deepEqual(await child.emit(event, input), [{ cancel: true }]);
    assert.equal(child.diagnostics.length, before + 1);
  }
  assert.ok(child.diagnostics.every((message) => /bound.*launch session.*reload/.test(message)));
  assert.deepEqual(
    await child.emit("session_before_switch", {
      reason: "resume",
      targetSessionFile: child.ctx.sessionManager.getSessionFile(),
    }),
    [undefined],
  );
  await child.tool("shepard_progress", {
    message: "ordinary interaction survives refusal",
  });
  await child.emit("session_shutdown", { reason: "reload" });
});
for (const aborted of [false, true])
  test("same-file resume is not exit, preserving native cancellation=" + aborted, async (t) => {
    const f = await fixture(t),
      { id, child } = await f.running();
    assert.deepEqual(
      await child.emit("session_before_switch", {
        reason: "resume",
        targetSessionFile: child.ctx.sessionManager.getSessionFile(),
      }),
      [undefined],
    );
    if (aborted) {
      await child.emit("agent_settled", { aborted: true });
      await until(() => f.runtime.get(id).status === "stopped");
    }
    await child.emit("session_shutdown", { reason: "resume" });
    await until(() => {
      const task = f.runtime.get(id);
      return task.kind === "child" && task.connection === "disconnected";
    });
    const task = f.runtime.get(id);
    assert.equal(task.status, aborted ? "stopped" : "running");
    if (aborted) assert.ok(task.status === "stopped" && task.cause === "interrupt");
    assert.doesNotMatch(task.diagnostic ?? "", /Child session ended/);
    assert.deepEqual(f.closed, []);
  });
for (const outcome of ["ready", "timeout"] as const)
  test("early readiness replaced during native startup requires current readiness: " + outcome, async (t) => {
    const startup = deferred(t),
      deadline = new AbortController(),
      timeout = t.mock.method(AbortSignal, "timeout", () => deadline.signal);
    const f = await fixture(t);
    holdStartupReturn(t, f.panes, startup.gate);
    const id = await f.runtime.start("test", "current binding only");
    await until(() => "sessionFile" in f.runtime.get(id));
    assert.equal(timeout.mock.callCount(), 0);
    const binding = f.bindings.get(id)!;
    const messages: string[] = [];
    const replacement = await connect(
      binding,
      {
        assign: ({ prompt }) => {
          messages.push(prompt);
          return { submitted: true };
        },
        guidance: () => ({ submitted: true }),
        reply: () => ({ replied: true }),
        cancelQuestion: () => ({}),
        abort: () => ({}),
        shutdown: () => ({}),
      },
      new AbortController().signal,
    );
    t.after(() => replacement.dispose());
    startup.release();
    await until(() => timeout.mock.callCount() === 1);
    await replacement.rpc.progress({ message: "unready startup probe" });
    assert.deepEqual(f.children.get(id)!.messages, []);
    assert.equal(f.runtime.get(id).status, "starting");
    assert.deepEqual(messages, []);
    if (outcome === "ready") {
      await replacement.rpc.ready({
        model: binding.model,
        cwd: process.cwd(),
        sessionFile: "replacement-session.jsonl",
      });
      await f.running(id);
      assert.deepEqual(messages, ["current binding only"]);
    } else {
      deadline.abort(new DOMException("Readiness expired", "TimeoutError"));
      assert.equal((await f.settled(id)).status, "failed");
      assert.deepEqual(messages, []);
    }
    assert.deepEqual(f.children.get(id)!.messages, []);
  });
for (const [loss, outcome] of [
  ["unavailable", "ready"],
  ["initializing", "failure"],
  ["unavailable", "timeout"],
] as const)
  test(`same-connection permission readiness loss: ${loss}, ${outcome}`, async (t) => {
    const startup = deferred(t),
      handshake = deferred(t),
      deadline = new AbortController(),
      timeout = t.mock.method(AbortSignal, "timeout", () => deadline.signal),
      f = await fixture(t);
    holdStartupReturn(t, f.panes, startup.gate);
    const id = await f.runtime.start("test", "current permission readiness");
    await until(() => "sessionFile" in f.runtime.get(id));
    const child = f.children.get(id)!,
      binding = f.bindings.get(id)!,
      permission = f.permissions.get(id)!,
      replacement = fakePermissions(binding),
      connect = replacement.service.connectDelegation;
    t.mock.method(replacement.service, "connectDelegation", async (...args: Parameters<typeof connect>) => {
      await handshake.gate;
      if (outcome === "failure") throw new Error("permission activation failed");
      return connect(...args);
    });
    let service: typeof permission.service | undefined = loss === "unavailable" ? undefined : replacement.service;
    const lookup = t.mock.method(permission.provider, "getPermissionsService", () => service);
    child.pi.events.emit("permissions:ready", {});
    await until(() => lookup.mock.callCount() > 0);
    await assert.rejects(child.tool("shepard_progress", { message: "not ready" }));
    await child.emit("agent_start");
    await until(() => f.runtime.get(id).activity === "working");
    assert.equal(timeout.mock.callCount(), 0);
    startup.release();
    await until(() => timeout.mock.callCount() === 1);
    await f.runtime.wait([id], 1);
    assert.equal(f.runtime.get(id).status, "starting");
    assert.deepEqual(child.messages, []);
    if (outcome === "timeout") deadline.abort(new DOMException("Expired", "TimeoutError"));
    else {
      service = replacement.service;
      child.pi.events.emit("permissions:ready", {});
      handshake.release();
    }
    if (outcome === "ready") {
      await f.running(id);
      assert.deepEqual(child.messages, ["current permission readiness"]);
    } else {
      assert.equal((await f.settled(id)).status, "failed");
      assert.deepEqual(child.messages, []);
    }
  });
for (const completed of [false, true])
  test("post-readiness initialization failure reaches the owner; completed=" + completed, async (t) => {
    const f = await fixture(t);
    const { id, child } = await f.running();
    if (completed) await f.complete(id, "first accepted response");
    const permissions = f.permissions.get(id)!;
    for (const cause of ["later initialization failed", "newest initialization failed"]) {
      const handshake = deferred(t);
      let connecting = false;
      permissions.provider.getPermissionsService = () => ({
        ...permissions.service,
        connectDelegation: async () => {
          connecting = true;
          await handshake.gate;
          throw new Error(cause);
        },
      });
      child.pi.events.emit("permissions:ready", {});
      await until(() => connecting);
      // Only the first refresh of an unfinished assignment precedes terminal initialization failure.
      if (!completed && cause === "later initialization failed") await expectReminder(child);
      else assert.deepEqual(await beforeSettle(child), [undefined]);
      handshake.release();
      await until(() => child.diagnostics.some((message) => message.includes(cause)));
      await until(() => {
        const task = f.runtime.get(id);
        return (task.status === "failed" && task.error === cause) || task.diagnostic?.includes(cause) === true;
      });
      assert.deepEqual(await beforeSettle(child), [undefined]);
      const task = f.runtime.get(id);
      assert.equal(task.status, completed ? "completed" : "failed");
      if (completed)
        assert.ok(task.kind === "child" && task.status === "completed" && task.response === "first accepted response");
      await assert.rejects(child.tool("shepard_progress", { message: "uninitialized" }), new RegExp(cause));
    }
  });
