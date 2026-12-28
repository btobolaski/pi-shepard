import test from "node:test";
import assert from "node:assert/strict";
import { cp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { terminal } from "../src/types.ts";
import { agent, deferred, until } from "./harness.ts";
import { fixture, assertCompleted } from "./runtime-fixture.ts";

async function examples(t: test.TestContext) {
  const f = await fixture(t, { limit: 1 });
  await cp("examples/agents/reviewer.json", join(f.home, "agents/reviewer.json"));
  await cp("examples/workflows", join(f.home, "workflows"), {
    recursive: true,
  });
  return f;
}
test("workflow arguments fail before any task is launched", async (t) => {
  const f = await examples(t);
  await assert.rejects(f.runtime.workflow("single", {}), /arguments/);
  assert.equal(f.runtime.summaries().length, 0);
});
for (const contract of ["input", "output"] as const)
  for (const rule of ["required", "optional"] as const)
    test(`workflow ${contract} ${rule} fields ignore inherited members`, async (t) => {
      const f = await fixture(t),
        body = `${contract}Schema.${rule === "required" ? 'required=["constructor"]' : 'properties={constructor:{type:"string"}}'};
          export let invoked=false;export default()=>{invoked=true;return {};};`;
      if (contract === "input" && rule === "required") {
        await assert.rejects(f.workflow(body));
        const module = await import(pathToFileURL(join(f.home, "workflows/case/workflow.mjs")).href);
        assert.equal(module.invoked, false);
        assert.equal(f.runtime.summaries().length, 0);
      } else {
        const { id, module } = await f.workflow(body),
          task = await f.settled(id);
        assert.equal(module.invoked, true);
        assert.equal(task.status, rule === "required" ? "failed" : "completed");
      }
      assert.equal(f.children.size, 0);
    });
for (const [schemaName, invalid] of [
  ["inputSchema", 'inputSchema.required=["missing"];'],
  ["outputSchema", 'outputSchema.type="number";'],
])
  for (const flag of [1, "yes"])
    test(`workflow rejects asynchronous ${schemaName} ${flag} before execution`, async (t) => {
      const f = await fixture(t);
      await assert.rejects(
        f.workflow(`${schemaName}.$async=${JSON.stringify(flag)};${invalid}
          export let invoked=false;export default()=>{invoked=true;return {};};`),
        /asynchronous schemas are unsupported/,
      );
      const module = await import(pathToFileURL(join(f.home, "workflows/case/workflow.mjs")).href);
      assert.equal(module.invoked, false);
      assert.equal(f.runtime.summaries().length, 0);
      assert.equal(f.children.size, 0);
    });
for (const schemaName of ["inputSchema", "outputSchema"])
  test(`workflow rejects unsupported ${schemaName} format before execution`, async (t) => {
    const f = await fixture(t);
    await assert.rejects(
      f.workflow(`${schemaName}.format="email";export let invoked=false;export default()=>{invoked=true;return {};};`),
      /unsupported schema format.*email/,
    );
    const module = await import(pathToFileURL(join(f.home, "workflows/case/workflow.mjs")).href);
    assert.equal(module.invoked, false);
    assert.equal(f.runtime.summaries().length, 0);
    assert.equal(f.children.size, 0);
  });
test("single example derives membership from configured children", async (t) => {
  const f = await examples(t),
    id = await f.runtime.workflow("single", { prompt: "one" });
  await until(() => f.runtime.get(id).children.length === 1 && f.children.size === 1);
  const child = f.runtime.get(id).children[0];
  await f.complete(child, "text response");
  const result = await f.settled(id);
  assert.ok(result.kind === "workflow" && result.status === "completed");
  assert.deepEqual(result.result, { response: "text response" });
  assert.deepEqual(result.children, [child]);
  assert.ok(f.history.filter((entry) => entry.kind === "workflow").every((entry) => !Object.hasOwn(entry, "children")));
});
test("direct and parallel workflow children share admission and configuration", async (t) => {
  const f = await examples(t),
    { taskId: direct } = await f.runtime.start("reviewer", "direct", "Test session");
  await f.running(direct);
  const id = await f.runtime.workflow("parallel", { prompts: ["a", "b"] });
  await until(() => f.runtime.get(id).children.length === 2);
  assert.equal(f.runtime.get(f.runtime.get(id).children[0]).status, "queued");
  await f.complete(direct, "direct");
  assert.equal(f.runtime.get(id).status, "running");
  const followUps = () => f.notices.filter((notice) => notice.trigger).map(({ task }) => task.taskId);
  assert.deepEqual(followUps(), [direct]);
  for (const child of f.runtime.get(id).children) {
    await f.running(child);
    const task = f.runtime.get(child);
    assert.ok(task.kind === "child" && task.agent === "reviewer" && task.model === "openai-codex/gpt-6.1-sol");
    await f.complete(child, child);
  }
  assert.equal((await f.settled(id)).status, "completed");
  assert.deepEqual(followUps(), [direct, id]);
});
for (const cause of ["stop", "failure"])
  test(
    "workflow " + cause + " cancels completed descendants' current questions without replacing their outcome",
    async (t) => {
      const f = await fixture(t);
      const { id, module } = await f.workflow(
        'export let finish;export default async ctx=>{await ctx.run("a",{agent:"test",prompt:"a"});return new Promise(resolve=>{finish=resolve});};',
      );
      await until(() => f.runtime.get(id).children.length === 1);
      const childId = f.runtime.get(id).children[0];
      const { child } = await f.running(childId);
      await f.complete(childId, "first accepted response");
      await until(() => typeof module.finish === "function");
      const asking = child.tool("shepard_ask", {
        question: "post-task descendant",
      });
      void asking.catch(() => {});
      await until(() => f.runtime.get(childId).questions.length === 1);
      if (cause === "stop") await f.runtime.control(id, "stop");
      module.finish(cause === "failure" ? { invalid: NaN } : {});
      await until(() => terminal(f.runtime.get(id)));
      assert.equal(f.runtime.get(childId).questions[0].state, "cancelled");
      await assert.rejects(asking, /cancelled/);
      assertCompleted(f.runtime, childId, "first accepted response");
      assert.equal(child.abortRequests(), 0);
      assert.deepEqual(f.closed, []);
    },
  );
for (const outcome of ["throw", "invalid"] as const)
  test(
    "workflow " + outcome + " survives recording failure and terminal stop still controls descendants",
    async (t) => {
      const f = await fixture(t);
      const { id, module } = await f.workflow(
        'export let finish;export default async ctx=>{await ctx.run("done",{agent:"test",prompt:"done"});void ctx.run("active",{agent:"test",prompt:"active"});await new Promise(resolve=>finish=resolve);' +
          (outcome === "throw" ? 'throw new Error("handler failure");' : "return {bad:NaN};") +
          "};",
      );
      t.after(() => module.finish?.());
      await until(() => f.runtime.get(id).children.length === 1);
      const done = f.runtime.get(id).children[0];
      await f.complete(done, "first child outcome");
      await until(() => f.runtime.get(id).children.length === 2);
      const active = f.runtime.get(id).children[1];
      const { child } = await f.running(active);
      const abort = t.mock.method(child.ctx, "abort", async () => {});
      f.failRecording(true);
      module.finish();
      await until(() => f.runtime.get(id).status === "failed" && abort.mock.callCount() === 1);
      const first = f.runtime.get(id);
      assert.ok(first.status === "failed");
      assert.match(first.error, outcome === "throw" ? /handler failure/ : /JSON-compatible/);
      assert.ok(f.diagnostics.some((message) => message.includes(id) && message.includes("native append failed")));
      const unfinished = f.runtime.get(active);
      assert.ok(
        unfinished.kind === "child" &&
          unfinished.status === "running" &&
          unfinished.pendingControl === "stop" &&
          unfinished.activity === "unknown",
      );
      f.failRecording(false);
      const asking = f.children.get(done)!.tool("shepard_ask", { question: "current retained question" });
      void asking.catch(() => {});
      await until(() => f.runtime.get(done).questions.some((question) => question.state === "pending"));
      const stopped = await f.runtime.control(id, "stop");
      assert.ok(stopped.status === "failed" && stopped.error === first.error);
      assert.equal(abort.mock.callCount(), 2);
      assert.equal(f.runtime.get(done).questions.at(-1)?.state, "cancelled");
      await assert.rejects(asking, /cancelled/);
      assertCompleted(f.runtime, done, "first child outcome");
      assert.deepEqual(f.closed, []);
    },
  );
test("unprintable workflow rejection still cancels hidden owned descendants", async (t) => {
  const f = await fixture(t, { limit: 1 }),
    { id, module } = await f.workflow(`export let reject;
      export default ctx=>{
        void ctx.run("active",{agent:"test",prompt:"active"});
        void ctx.run("queued",{agent:"test",prompt:"queued"});
        return new Promise((_,fail)=>reject=fail);
      };`);
  await until(() => f.runtime.get(id).children.length === 2);
  const [active, queued] = f.runtime.get(id).children,
    { child } = await f.running(active),
    asking = child.tool("shepard_ask", { question: "Hidden consumer" });
  void asking.catch(() => {});
  await f.runtime.wait([id], 1000);
  const visible = f.host.visible,
    visibility = t.mock.method(f.host, "visible", (taskId: string) => taskId !== active && visible(taskId));
  module.reject({
    [Symbol.toPrimitive]() {
      throw new Error("conversion failed");
    },
  });
  await until(() => f.runtime.get(id).status === "failed");
  assert.equal(f.runtime.get(queued).status, "stopped");
  await until(() => child.abortRequests() === 1);
  await assert.rejects(asking);
  visibility.mock.restore();
  const task = f.runtime.get(active);
  assert.ok(task.kind === "child" && task.pendingControl === "stop");
  assert.equal(task.questions.at(-1)?.state, "cancelled");
  assert.deepEqual(f.closed, []);
});
test("workflow child visibility preserves wait rules, admission and hidden-descendant cancellation", async (t) => {
  const f = await fixture(t, { limit: 1 }),
    { id } = await f.workflow(
      'export default ctx=>Promise.all([ctx.run("a",{agent:"test",prompt:"a"}),ctx.run("b",{agent:"test",prompt:"b"})]).then(()=>({}));',
    );
  await until(() => f.runtime.get(id).children.length === 2);
  const [active, queued] = f.runtime.get(id).children,
    { child } = await f.running(active);
  const question = child.tool("shepard_ask", { question: "Decision?" });
  void question.catch(() => {});
  const wait = await f.runtime.wait([id], 1000);
  assert.equal(wait.reason, "question");
  assert.ok(wait.tasks.some((t) => t.taskId === active && t.questions.length));
  assert.deepEqual(wait.tasks.find((task) => task.taskId === id)?.children, [active, queued]);
  const visible = f.host.visible;
  const visibility = t.mock.method(f.host, "visible", (taskId: string) => taskId !== active && visible(taskId));
  assert.deepEqual(f.runtime.get(id).children, [queued]);
  await assert.rejects(f.runtime.wait([active], 1), /absent from the current branch/);
  assert.throws(() => f.runtime.get(active), /absent from the current branch/);
  const hidden = await f.runtime.wait([id], 1);
  assert.equal(hidden.reason, "timeout");
  assert.deepEqual(
    hidden.tasks.map((task) => task.taskId),
    [id, queued],
  );
  assert.deepEqual(hidden.tasks[0].children, [queued]);
  f.runtime.pump();
  assert.equal(f.runtime.get(queued).status, "queued");
  assert.equal(f.children.size, 1);
  await f.runtime.control(id, "stop");
  const stopped = await f.runtime.wait([id], 1);
  assert.equal(stopped.reason, "terminal");
  assert.deepEqual(stopped.tasks[0].children, [queued]);
  visibility.mock.restore();
  assert.deepEqual(f.runtime.get(id).children, [active, queued]);
  assert.deepEqual((await f.runtime.wait([id], 1)).tasks[0].children, [active, queued]);
  const unconfirmed = f.runtime.get(active);
  assert.ok(unconfirmed.kind === "child" && unconfirmed.pendingControl === "stop");
  assert.equal(unconfirmed.activity, "unknown");
  assert.equal(unconfirmed.status, "running");
  await until(() => child.abortRequests() === 1);
  await child.emit("agent_settled", { aborted: true });
  await until(() => terminal(f.runtime.get(active)));
  await assert.rejects(question, /abort|cancel/);
  for (const taskId of [id, queued, active]) assert.equal(f.runtime.get(taskId).status, "stopped");
  assert.equal(f.children.size, 1);
  assert.deepEqual(f.closed, []);
});
test("workflow step outcomes release admission without notifying; child communication keeps its route", async (t) => {
  const f = await fixture(t, { limit: 1 });
  const open = t.mock.method(f.panes, "open");
  const { id } = await f.workflow(`export default async ctx => Object.fromEntries(
    (await Promise.all(['a', 'b', 'c'].map(prompt => ctx.run(prompt, {agent:'test', prompt, name:'Review tests'}))))
      .map(outcome => [outcome.taskId, outcome])
  );`);
  await until(() => f.runtime.get(id).children.length === 3);
  const [done, failed, stopped] = f.runtime.get(id).children;
  const direct = await f.start("direct");
  const { child } = await f.running(done);
  await child.tool("shepard_progress", { message: "working" });
  const waiting = f.runtime.wait([id], 1000);
  const asking = child.tool("shepard_ask", { question: "which result?" });
  const question = (await waiting).tasks.find((task) => task.taskId === done)?.questions[0];
  assert.ok(question);
  await f.runtime.reply(done, question.questionId, "this result");
  await asking;
  await f.complete(done);
  await child.tool("shepard_progress", { message: "after completion" });
  const postTask = child.tool("shepard_ask", { question: "follow up?" });
  await until(() => f.runtime.get(done).questions.at(-1)?.state === "pending");
  await f.runtime.reply(done, f.runtime.get(done).questions.at(-1)!.questionId, "yes");
  await postTask;
  await (await f.running(failed)).child.emit("session_compact_failed", { reason: "manual", errorMessage: "failed" });
  await (await f.running(stopped)).child.emit("agent_settled", { aborted: true });
  const workflow = await f.settled(id);
  assert.ok(workflow.kind === "workflow" && workflow.status === "completed");
  const names = open.mock.calls.map(({ arguments: [input] }) => [input.binding.taskId, input.name]);
  assert.deepEqual(
    names.filter(([taskId]) => taskId !== direct),
    [done, failed, stopped].map((taskId) => [taskId, "Review tests"]),
  );
  assert.deepEqual(workflow.result, {
    [done]: { taskId: done, status: "completed", response: "done" },
    [failed]: { taskId: failed, status: "failed", error: "failed" },
    [stopped]: { taskId: stopped, status: "stopped", cause: "interrupt" },
  });
  assert.deepEqual(
    [done, failed, stopped].map((taskId) => f.runtime.get(taskId).status),
    ["completed", "failed", "stopped"],
  );
  await f.complete(direct);
  assert.deepEqual(
    f.notices.map(({ task, trigger }) => [task.taskId, trigger, task.question?.postTask, task.progress?.postTask]),
    [
      [done, false, undefined, false],
      [done, true, false, false],
      [done, false, undefined, true],
      [done, true, true, true],
      [id, true, undefined, undefined],
      [direct, true, undefined, undefined],
    ],
  );
});
test("sequential workflow steps receive prior child responses", async (t) => {
  const f = await fixture(t),
    { id } = await f.workflow(
      'export default async ctx=>{const a=await ctx.run("a",{agent:"test",prompt:"a"});const b=await ctx.run("b",{agent:"test",prompt:a.response});return {response:b.response};};',
    );
  await until(() => f.runtime.get(id).children.length === 1);
  await f.complete(f.runtime.get(id).children[0], "first");
  await until(() => f.runtime.get(id).children.length === 2);
  const second = f.runtime.get(id).children[1],
    { child } = await f.running(second);
  assert.deepEqual(child.messages, ["first"]);
  await f.complete(second, "second");
  assert.equal((await f.settled(id)).status, "completed");
});
test("duplicate workflow step keys fail the invocation", async (t) => {
  const f = await fixture(t),
    { id } = await f.workflow(
      'export default ctx=>{ctx.run("a",{agent:"test",prompt:"a"});ctx.run("a",{agent:"test",prompt:"b"});return {};};',
    );
  assert.equal((await f.settled(id)).status, "failed");
});
for (const handling of ["caught", "ignored", "uncaught"] as const)
  test("workflow launch rejection before child creation: " + handling, async (t) => {
    const f = await fixture(t),
      { id, module } = await f.workflow(`import assert from "node:assert/strict";
        export let attempt;
        export default async ctx=>{
          attempt=ctx.run("missing",{agent:"missing",prompt:"no child"});
          ${
            handling === "caught"
              ? 'await attempt.catch(() => assert.throws(() => ctx.run("missing", {agent:"test",prompt:"retry"})));'
              : handling === "uncaught"
                ? "await attempt;"
                : ""
          }
          return {ok:true};
        };`),
      task = await f.settled(id);
    await assert.rejects(module.attempt);
    assert.equal(task.status, handling === "uncaught" ? "failed" : "completed");
    assert.deepEqual(task.children, []);
    assert.equal(f.runtime.summaries().length, 1);
    assert.equal(f.children.size, 0);
    if (task.kind === "workflow" && task.status === "completed") assert.deepEqual(task.result, { ok: true });
  });
test("ignored launch rejection still drains pending admissions and children admitted during draining", async (t) => {
  const admission = deferred(t),
    f = await fixture(t),
    start = f.runtime.start.bind(f.runtime);
  let entered = false;
  t.mock.method(f.runtime, "start", async (...args: Parameters<typeof start>) => {
    if (args[1] === "first") {
      entered = true;
      await admission.gate;
    }
    return start(...args);
  });
  const { id } = await f.workflow(`export default ctx=>{
    void ctx.run("throw",new Proxy({agent:"test",prompt:"ignored"},{ownKeys(){throw new Error("enumeration failed");}}));
    ctx.run("first",{agent:"test",prompt:"first"}).then(()=>ctx.run("later",{agent:"test",prompt:"later"}));
    return {};
  };`);
  await until(() => entered);
  assert.equal((await f.runtime.wait([id], 1)).reason, "timeout");
  assert.deepEqual(f.runtime.get(id).children, []);
  admission.release();
  await until(() => f.runtime.get(id).children.length === 1);
  await f.complete(f.runtime.get(id).children[0]);
  await until(() => f.runtime.get(id).children.length === 2);
  assert.equal(f.runtime.get(id).status, "running");
  await f.complete(f.runtime.get(id).children[1]);
  assert.equal((await f.settled(id)).status, "completed");
});
for (const retention of [undefined, false])
  test(`valid FAIL report is available during cleanup (retainChildren: ${retention})`, async (t) => {
    const gate = deferred(t);
    const f = await fixture(t);
    const probe = t.mock.method(f.panes, "probeShutdown", () => gate.gate.then(() => true));
    const { id } = await f.workflow(`
      ${retention === false ? "export const retainChildren = false;" : ""}
      export default async ctx => {
        await ctx.run('review', {agent:'test', prompt:'review'});
        return {verdict:'FAIL'};
      };
    `);
    await until(() => f.runtime.get(id).children.length === 1);
    const childId = f.runtime.get(id).children[0];
    assert.equal(probe.mock.callCount(), 0);
    const waiting = f.runtime.wait([id], 1000);
    await f.complete(childId);
    const {
      reason,
      tasks: [report],
    } = await waiting;
    assert.equal(reason, "terminal");
    assert.ok(report.kind === "workflow" && report.status === "completed");
    assert.deepEqual(report.result, { verdict: "FAIL" });
    await until(() => probe.mock.callCount() === 1);
    assert.deepEqual(f.closed, []);
    const replay = f.restore(structuredClone(f.history));
    const replayedChild = replay.get(childId);
    assert.ok(
      replayedChild.kind === "child" && replayedChild.resource?.open && replayedChild.connection === "disconnected",
    );
    assert.equal(replay.get(id).status, "completed");
    gate.release();
    await until(() => f.closed.length === 1);
    await replay.dispose();
    assert.equal(probe.mock.callCount(), 1);
    assert.deepEqual(f.closed, ["pane-" + childId]);
    await assert.rejects(f.runtime.send(childId, "do not reopen"), /resource is closed/);
  });

async function childByPrompt(f: Awaited<ReturnType<typeof fixture>>, prompt: string) {
  const matching = () => [...f.children].find(([, child]) => child.messages[0] === prompt);
  await until(() => !!matching());
  return matching()![0];
}

test("cleanup includes an early quit by a hidden child and late admissions without blocking siblings", async (t) => {
  const releaseHidden = deferred(t);
  const f = await fixture(t);
  const { id } = await f.workflow(`
    export default ctx => {
      const report = {};
      void ctx.run('first', {agent:'test', prompt:'handled'}).then(step => {
        report.handled = step.status;
        return ctx.run('late', {agent:'test', prompt:'late'});
      });
      return report;
    };
  `);
  const handled = await childByPrompt(f, "handled");
  await f.children.get(handled)!.emit("session_shutdown", { reason: "quit" });
  await until(() => {
    const task = f.runtime.get(handled);
    return task.kind === "child" && task.connection === "disconnected";
  });
  const late = await childByPrompt(f, "late");
  const hidden = f.history.filter((entry) => entry.taskId === handled);
  f.history.splice(0, f.history.length, ...f.history.filter((entry) => entry.taskId !== handled));
  assert.equal(f.children.get(handled)!.shutdownRequests(), 0);
  assert.equal(f.runtime.get(id).status, "running");
  t.mock.method(f.panes, "probeShutdown", async (_resource: unknown, taskId: string) => {
    if (taskId === late) throw new Error("cannot verify late resource");
    await releaseHidden.gate;
    return true;
  });
  await f.complete(late);
  const report = await f.settled(id);
  assert.ok(report.kind === "workflow" && report.status === "completed");
  assert.deepEqual(report.result, { handled: "failed" });
  assert.deepEqual(report.children, [late]);
  await until(() => f.diagnostics.some((message) => message.includes(late) && /cannot verify late/.test(message)));
  releaseHidden.release();
  await until(() => f.closed.length === 1);
  assert.equal(f.children.get(handled)!.shutdownRequests(), 0);
  assert.equal(f.children.get(late)!.shutdownRequests(), 1);
  assert.deepEqual(f.closed, ["pane-" + handled]);
  assert.ok(f.history.every((entry) => entry.taskId !== handled));
  f.history.push(...hidden);
  const failed = f.runtime.get(handled);
  assert.ok(
    failed.kind === "child" &&
      failed.status === "failed" &&
      failed.error === "Child session ended: quit" &&
      failed.resource?.open === false,
  );
  assertCompleted(f.runtime, late, "done");
});

test("cleanup ignores direct, other-workflow, undispatched and already closed resources", async (t) => {
  const f = await fixture(t);
  const direct = await f.start("direct");
  await f.complete(direct);
  const { id: other } = await f.workflow(
    `
    export const retainChildren = true;
    export default async ctx => {await ctx.run('other', {agent:'test', prompt:'other'}); return {};};
  `,
    "other",
  );
  const unrelated = await childByPrompt(f, "other");
  await f.complete(unrelated);
  assert.equal((await f.settled(other)).status, "completed");
  await writeFile(join(f.home, "agents/broken.json"), JSON.stringify({ ...agent, name: "broken" }));
  const open = f.panes.open;
  t.mock.method(f.panes, "open", (...args: Parameters<typeof open>) => {
    if (args[0].agent.name !== "broken") return open(...args);
    args[1]({ kind: "pane", id: "undispatched-pane", open: true });
    return Promise.reject(new Error("failed before dispatch"));
  });
  const { id } = await f.workflow(`
    export default ctx => {
      void ctx.run('closed', {agent:'test', prompt:'already closed'});
      void ctx.run('broken', {agent:'broken', prompt:'never dispatched'});
      void ctx.run('open', {agent:'test', prompt:'open'});
      return {};
    };
  `);
  const alreadyClosed = await childByPrompt(f, "already closed"),
    eligible = await childByPrompt(f, "open");
  await f.complete(alreadyClosed);
  await f.runtime.control(alreadyClosed, "close");
  await f.complete(eligible);
  const report = await f.settled(id);
  assert.equal(report.status, "completed");
  await until(() => f.closed.length === 2);
  const undispatched = report.children.find((taskId) => !f.children.has(taskId))!;
  const neverDispatched = f.runtime.get(undispatched);
  assert.ok(neverDispatched.kind === "child" && neverDispatched.status === "failed" && neverDispatched.resource?.open);
  for (const unchanged of [direct, unrelated, alreadyClosed])
    assert.equal(f.children.get(unchanged)!.shutdownRequests(), 0);
  assert.equal(f.children.get(eligible)!.shutdownRequests(), 1);
  assert.deepEqual(f.closed, ["pane-" + alreadyClosed, "pane-" + eligible]);
  assert.deepEqual(f.diagnostics, []);
});

test("invalid retention export rejects invocation before running the workflow or creating work", async (t) => {
  const f = await fixture(t);
  const open = t.mock.method(f.panes, "open");
  await assert.rejects(
    f.workflow(`
    export const retainChildren = 'true';
    export let invoked = false;
    export default async ctx => {
      invoked = true;
      await ctx.run('child', {agent:'test', prompt:'must not launch'});
      return {};
    };
  `),
    /Unavailable workflow case.*retainChildren.*boolean/,
  );
  const definition = await import(pathToFileURL(join(f.home, "workflows/case/workflow.mjs")).href);
  assert.equal(definition.invoked, false);
  assert.deepEqual(f.runtime.summaries(), []);
  assert.equal(open.mock.callCount(), 0);
});

test("retainChildren lets a completed workflow child receive guidance and send post-task messages", async (t) => {
  const f = await fixture(t);
  const { id } = await f.workflow(`export const retainChildren = true;
    export default async ctx => ({response: (await ctx.run('one', {agent:'test', prompt:'initial'})).response});
  `);
  await until(() => f.runtime.get(id).children.length === 1);
  const childId = f.runtime.get(id).children[0];
  const { child } = await f.running(childId);
  await f.complete(childId, "accepted");
  const before = await f.settled(id);
  assert.ok(before.status === "completed");
  assert.deepEqual(await f.runtime.send(childId, "follow up"), { taskId: childId, submitted: true });
  assert.deepEqual(child.messages, ["initial", "follow up"]);
  const progress = await child.tool("shepard_progress", { message: "extra detail" });
  assert.deepEqual(progress.details, { taskId: childId, postTask: true });
  assert.deepEqual(f.runtime.get(id), before);
  assertCompleted(f.runtime, childId, "accepted");
  assert.equal(child.shutdownRequests(), 0);
  assert.deepEqual(f.closed, []);
});

for (const ending of ["stop", "execution error", "invalid output", "recording error"] as const)
  test(`no graceful shutdown after workflow ${ending}`, async (t) => {
    const f = await fixture(t);
    const { id, module } = await f.workflow(`export let finish;
      export default async ctx => {
        await ctx.run('one', {agent:'test', prompt:'initial'});
        await new Promise(resolve => finish = resolve);
        ${ending === "execution error" ? "throw new Error('execution failed');" : `return ${ending === "invalid output" ? "false" : "{}"};`}
      };
    `);
    await until(() => f.runtime.get(id).children.length === 1);
    const childId = f.runtime.get(id).children[0];
    await f.complete(childId, "accepted");
    await until(() => typeof module.finish === "function");
    if (ending === "stop") await f.runtime.control(id, "stop");
    if (ending === "recording error") {
      const record = f.host.record;
      t.mock.method(f.host, "record", (...args: Parameters<typeof record>) => {
        if (args[0].kind === "workflow" && args[0].status === "completed") throw new Error("result append failed");
        return record(...args);
      });
    }
    module.finish();
    const result = await f.settled(id);
    assert.equal(result.status, ending === "stop" ? "stopped" : "failed");
    if (ending === "recording error") assert.ok(result.status === "failed" && result.error === "result append failed");
    assertCompleted(f.runtime, childId, "accepted");
    assert.deepEqual(await f.runtime.send(childId, "still live"), { taskId: childId, submitted: true });
    assert.equal(f.children.get(childId)!.shutdownRequests(), 0);
    assert.deepEqual(f.closed, []);
  });

test("rejected admission cannot hide a child that is already owned", async (t) => {
  const f = await fixture(t),
    start = f.runtime.start.bind(f.runtime);
  t.mock.method(f.runtime, "start", async (...args: Parameters<typeof start>) => {
    await start(...args);
    throw new Error("failure after child creation");
  });
  const { id } = await f.workflow(
    'export default ctx=>{void ctx.run("owned",{agent:"test",prompt:"owned"});return {};};',
  );
  await until(() => f.runtime.get(id).children.length === 1);
  const child = f.runtime.get(id).children[0];
  await f.running(child);
  assert.equal((await f.runtime.wait([id], 1)).reason, "timeout");
  await f.complete(child, "owned outcome");
  assert.equal((await f.settled(id)).status, "completed");
  assertCompleted(f.runtime, child, "owned outcome");
});
test("workflows may explicitly handle child failure", async (t) => {
  const f = await fixture(t, { fail: true }),
    { id } = await f.workflow(
      'export default async ctx=>{const result=await ctx.run("a",{agent:"test",prompt:"a"});return {status:result.status};};',
    );
  const task = await f.settled(id);
  assert.ok(task.kind === "workflow" && task.status === "completed");
  assert.deepEqual(task.result, { status: "failed" });
  assert.equal(task.children.length, 1);
});
for (const [name, body] of Object.entries({
  undefined: "return undefined;",
  invalid: 'return "not an object";',
  error: 'throw new Error("handler failed");',
  nonjson: "return {value:NaN};",
  "array-property": 'return {list:Object.assign([1],{extra:"lost"})};',
  "array-symbol": 'return {list:Object.assign([1],{[Symbol("lost")]:true})};',
  captured: "let reads=0;return {get value(){return ++reads<=2 ? 1 : NaN;}};",
}))
  test("workflow rejects " + name + " output", async (t) => {
    const f = await fixture(t),
      { id } = await f.workflow("export default ()=>{" + body + "};");
    assert.equal((await f.settled(id)).status, "failed");
  });
for (const read of [2, 3])
  test("final result getter " + read + " cannot admit an unaccounted step", async (t) => {
    const f = await fixture(t),
      { id, module } = await f.workflow(`export let late;export default ctx=>{
        ctx.run("first",{agent:"test",prompt:"first"});
        let reads=0;
        return {get value(){if(++reads===${read}) late=ctx.run("late",{agent:"missing",prompt:"late"});return 1;}};
      };`);
    await until(() => f.runtime.get(id).children.length === 1);
    const first = f.runtime.get(id).children[0];
    await f.complete(first, "immutable accepted child");
    const task = await f.settled(id);
    assert.ok(task.status === "completed" && task.kind === "workflow");
    assert.deepEqual(task.result, { value: 1 });
    await assert.rejects(module.late, /Workflow is finalizing or has already settled/);
    assert.deepEqual(f.runtime.get(id).children, [first]);
    assertCompleted(f.runtime, first, "immutable accepted child");
  });
test("output validation checks the captured property set", async (t) => {
  const f = await fixture(t),
    { id } = await f.workflow(
      'outputSchema.required=["value"];export default ()=>Object.defineProperty({},"value",{value:1});',
    );
  assert.equal((await f.settled(id)).status, "failed");
});
test("early workflow returns still wait for every launched step", async (t) => {
  const f = await fixture(t),
    { id, module } = await f.workflow(
      'export let later;export default ctx=>{ctx.run("a",{agent:"test",prompt:"a"});later=()=>ctx.run("b",{agent:"test",prompt:"b"});return {};};',
    );
  await until(() => f.runtime.get(id).children.length === 1);
  const late = module.later();
  void late.catch(() => {});
  await until(() => f.runtime.get(id).children.length === 2);
  const [a, b] = f.runtime.get(id).children;
  await f.running(a);
  await f.running(b);
  await f.complete(a, "a");
  assert.equal(f.runtime.get(id).status, "running");
  await f.complete(b, "b");
  assert.equal((await f.settled(id)).status, "completed");
});
test("workflow failure closes admission before synchronous abort listeners", async (t) => {
  const f = await fixture(t),
    { id, module } = await f.workflow(`
    export let late;
    export default ctx => {
      ctx.signal.addEventListener("abort", () => { late = ctx.run("late", {agent:"missing",prompt:"late"}); });
      throw new Error("workflow failure");
    };
  `);
  assert.equal((await f.settled(id)).status, "failed");
  await assert.rejects(module.late, /Workflow is finalizing or has already settled/);
  assert.deepEqual(f.runtime.get(id).children, []);
  assert.equal(f.runtime.summaries().length, 1);
});
test("invalid workflow output cancels unfinished children", async (t) => {
  const f = await fixture(t),
    { id, module } = await f.workflow(
      'export let finish;export default ctx=>{ctx.run("a",{agent:"test",prompt:"a"});return new Promise(resolve=>{finish=resolve;});};',
    );
  await until(() => f.runtime.get(id).children.length === 1);
  const child = f.runtime.get(id).children[0];
  await f.running(child);
  module.finish(undefined);
  assert.equal((await f.settled(id)).status, "failed");
  const native = f.children.get(child)!;
  await until(() => native.abortRequests() === 1);
  const pending = f.runtime.get(child);
  assert.ok(pending.kind === "child" && pending.pendingControl === "stop");
  assert.equal(pending.activity, "unknown");
  await native.emit("agent_settled", { aborted: true });
  await until(() => terminal(f.runtime.get(child)));
});
test("output validation happens after launched steps can mutate the result", async (t) => {
  const f = await fixture(t),
    { id } = await f.workflow(
      'export default ctx=>{const result={value:"valid"};ctx.run("a",{agent:"test",prompt:"a"}).then(()=>{result.value=undefined;});return result;};',
    );
  await until(() => f.runtime.get(id).children.length === 1);
  const child = f.runtime.get(id).children[0];
  await f.complete(child, "immutable child outcome");
  assert.equal((await f.settled(id)).status, "failed");
  assertCompleted(f.runtime, child, "immutable child outcome");
});
test("omitted and undefined workflow session names default to the installed agent key", async (t) => {
  const f = await fixture(t);
  const open = t.mock.method(f.panes, "open");
  const { id, module } = await f.workflow(`
    export let agentReads = 0;
    export default async ctx => {
      await Promise.all([
        ctx.run("omitted", { agent: "test", prompt: "assignment one" }),
        ctx.run("undefined", {
          get agent() { return ++agentReads === 1 ? "test" : "missing"; },
          prompt: "assignment two",
          name: undefined
        })
      ]);
      return {};
    };
  `);
  await until(() => f.runtime.get(id).children.length === 2);
  await Promise.all(f.runtime.get(id).children.map((child) => f.complete(child)));
  assert.equal((await f.settled(id)).status, "completed");
  assert.equal(module.agentReads, 1);
  assert.deepEqual(
    open.mock.calls.map(({ arguments: [input] }) => [input.binding.agentName, input.name]),
    [
      ["test", "test"],
      ["test", "test"],
    ],
  );
});

test("workflow reads an inherited name getter once and launches with its first value", async (t) => {
  const f = await fixture(t);
  const open = t.mock.method(f.panes, "open");
  const { id, module } = await f.workflow(`
    export let nameReads = 0;
    export default async ctx => {
      const input = Object.assign(Object.create({
        get name() { return ++nameReads === 1 ? "  Review tests  " : "Wrong name"; }
      }), { agent: "test", prompt: "assignment" });
      return ctx.run("review", input);
    };
  `);
  await until(() => f.runtime.get(id).children.length === 1);
  const [child] = f.runtime.get(id).children;
  await f.complete(child);
  assert.equal((await f.settled(id)).status, "completed");
  assert.equal(module.nameReads, 1);
  assert.equal(open.mock.calls[0].arguments[0].name, "Review tests");
});

test("malformed workflow step inputs reject admissions, preserve keys and create no children", async (t) => {
  const f = await fixture(t);
  const open = t.mock.method(f.panes, "open");
  const { id } = await f.workflow(`
    import assert from "node:assert/strict";
    export default async ctx => {
      const input = { agent: "test", prompt: "assignment" };
      const failure = new Error("input access failed");
      const rejected = Symbol();
      assert.throws(() => ctx.run("", input));
      for (const [key, args, expected] of [
        ["null", { ...input, name: null }, /^name/],
        ["blank", { ...input, name: "   " }, /^name/],
        ["inherited-null", Object.assign(Object.create({ name: null }), input), /^name/],
        ["inherited-blank", Object.assign(Object.create({ name: "   " }), input), /^name/],
        ["invalid-agent", { ...input, agent: "-bad" }, /^Unavailable agent -bad: .*name must be kebab-case/],
        ["missing-prompt", { agent: "test" }],
        ["null-input", null],
        ["override", { ...input, name: "Review tests", model: "wrong" }],
        ["throw-agent", { ...input, get agent() { throw failure; } }, failure],
        ["throw-prompt", { ...input, get prompt() { throw failure; } }, failure],
        ["throw-name", { ...input, get name() { throw failure; } }, failure],
        ["enumerate", new Proxy(input, { ownKeys() { throw failure; } }), failure]
      ]) {
        const result = await ctx.run(key, args).catch(error => {
          if (expected instanceof RegExp) assert.match(error.message, expected);
          else if (expected) assert.equal(error, expected);
          else assert.equal(error.constructor, Error);
          return rejected;
        });
        assert.equal(result, rejected, key);
        assert.throws(() => ctx.run(key, input));
      }
      return {};
    };
  `);
  const task = await f.settled(id);
  assert.equal(task.status, "completed", task.status === "failed" ? task.error : undefined);
  assert.deepEqual(task.children, []);
  assert.ok(f.history.every((entry) => entry.kind === "workflow"));
  assert.equal(open.mock.callCount(), 0);
});
for (const [label, call] of [
  ["empty key", 'ctx.run("", { agent: "test", prompt: "assignment" })'],
  ["missing prompt", 'ctx.run("step", { agent: "test" })'],
])
  test("workflow fails on an uncaught " + label, async (t) => {
    const f = await fixture(t);
    const { id } = await f.workflow("export default ctx => " + call + ";");
    const task = await f.settled(id);
    assert.equal(task.status, "failed");
    assert.deepEqual(task.children, []);
    assert.ok(f.history.every((entry) => entry.kind === "workflow"));
  });

test("ctx.run rejects a non-string agent without reading the prompt", async (t) => {
  const f = await fixture(t);
  const { id, module } = await f.workflow(`
    export let promptReads = 0;
    export default ctx => ctx.run("invalid", {
      agent: 42,
      get prompt() { promptReads++; throw new Error("prompt getter evaluated"); }
    });
  `);
  const task = await f.settled(id);
  assert.ok(task.status === "failed");
  assert.match(task.error, /accepts only agent, prompt and name/);
  assert.equal(module.promptReads, 0);
  assert.deepEqual(task.children, []);
});
test("settled workflow callbacks cannot admit new children", async (t) => {
  const f = await fixture(t),
    { id, module } = await f.workflow(
      'export let later;export default ctx=>{later=()=>ctx.run("late",{agent:"test",prompt:"x"});return {};};',
    );
  await f.settled(id);
  await assert.rejects(module.later(), {
    message: "Workflow is finalizing or has already settled",
  });
  assert.equal(f.runtime.summaries().length, 1);
  assert.equal(f.runtime.get(id).status, "completed");
});
for (const action of ["stop", "dispose"] as const)
  for (const settlement of ["resolve", "reject"] as const)
    test(`unresolved workflow execution finalizes locally after ${action}, then ${settlement}`, async (t) => {
      const f = await fixture(t),
        { id, module } = await f.workflow(`export let resolve,reject,later;
          export const execution=new Promise((ok,fail)=>{resolve=ok;reject=fail;});
          export default ctx=>{later=()=>ctx.run("late",{agent:"test",prompt:"late"});return execution;};`);
      assert.equal(f.runtime["coordinators"].has(id), true);
      if (action === "stop") await f.runtime.control(id, "stop");
      else await f.runtime.dispose();
      await until(() => !f.runtime["coordinators"].has(id));
      await assert.rejects(module.later(), /finalizing|settled/);
      const accepted = f.runtime.get(id),
        history = structuredClone(f.history);
      if (action === "stop") assert.ok(accepted.status === "stopped" && accepted.cause === "stop");
      else assert.equal(accepted.status, "running");
      if (settlement === "resolve") module.resolve({ late: true });
      else module.reject(new Error("late workflow rejection"));
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.deepEqual(f.runtime.get(id), accepted);
      assert.deepEqual(f.history, history);
      assert.deepEqual(f.diagnostics, []);
      assert.equal(f.children.size, 0);
    });
test("accepted workflow JSON cannot be changed through external references", async (t) => {
  const f = await fixture(t),
    { id, module } = await f.workflow('export const result={value:"accepted"};export default ()=>result;');
  await f.settled(id);
  module.result.value = "changed later";
  const task = f.runtime.get(id);
  assert.ok(task.kind === "workflow" && task.status === "completed");
  assert.deepEqual(task.result, { value: "accepted" });
  Object.assign(task.result!, { value: "changed through inspect" });
  assert.deepEqual(f.runtime.get(id), {
    ...task,
    result: { value: "accepted" },
  });
});

test("final validation rejects an array decorated while outstanding work settles", async (t) => {
  const f = await fixture(t),
    { id } = await f.workflow(
      'export default ctx=>{const result={list:[1]};ctx.run("one",{agent:"test",prompt:"one"}).then(()=>{result.list.extra="lost";});return result;};',
    );
  await until(() => f.runtime.get(id).children.length === 1);
  const child = f.runtime.get(id).children[0];
  await f.complete(child, "immutable response");
  const task = await f.settled(id);
  assert.ok(task.status === "failed");
  assert.match(task.error, /array properties/);
  assertCompleted(f.runtime, child, "immutable response");
});
test("later child completion cannot populate an initially invalid workflow return into acceptance", async (t) => {
  const f = await fixture(t),
    { id, module } = await f.workflow(
      'outputSchema.type="array";outputSchema.minItems=1;export const result=[];export let finish;export default async ctx=>{ctx.run("one",{agent:"test",prompt:"one"}).then(()=>result.push("late"));await new Promise(resolve=>{finish=resolve;});return result;};',
    );
  await until(() => f.runtime.get(id).children.length === 1 && !!module.finish);
  const child = f.runtime.get(id).children[0];
  await f.running(child);
  module.finish();
  const task = await f.settled(id);
  assert.ok(task.status === "failed");
  assert.match(task.error, /workflow result/);
  await f.complete(child, "late completed child");
  await until(() => module.result.length === 1);
  assert.equal(f.runtime.get(id).status, "failed");
  assert.ok(!("result" in f.runtime.get(id)));
  assertCompleted(f.runtime, child, "late completed child");
});
test("workflow code owns response validation and its bounded corrective attempts", async (t) => {
  const f = await fixture(t),
    { id, module } = await f.workflow(
      'export let attempts=0;export default async ctx=>{for(let i=0;i<2;i++){attempts++;const child=await ctx.run(String(i),{agent:"test",prompt:"structured response"});if(child.status!=="completed")throw new Error("child failed");try{const result=JSON.parse(child.response);if(typeof result.answer==="string")return result;}catch{}}throw new Error("invalid responses");};',
    );
  await until(() => f.runtime.get(id).children.length === 1);
  const first = f.runtime.get(id).children[0];
  await f.complete(first, "not JSON");
  await until(() => f.runtime.get(id).children.length === 2);
  await f.complete(f.runtime.get(id).children[1], '{"answer":"accepted"}');
  const task = await f.settled(id);
  assert.ok(task.kind === "workflow" && task.status === "completed");
  assert.deepEqual(task.result, { answer: "accepted" });
  assert.equal(module.attempts, 2);
  assert.equal(task.children.length, 2);
  assertCompleted(f.runtime, first, "not JSON");
});
