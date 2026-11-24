import test from "node:test";
import assert from "node:assert/strict";
import fs, { mkdir, readFile, stat, symlink, unlink, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  createAgentSession,
  parseArgs,
  SessionManager,
  SettingsManager,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

import { Herdr, nativeTools, protocolTools } from "../src/herdr.ts";
import { listen } from "../src/bridge.ts";
import { permissionBinding, type DelegationService, type PermissionProvider } from "../src/permissions.ts";
import {
  busyError,
  deferred,
  fakePi,
  fakePermissions,
  until,
  tempDir,
  mockPiPath,
  resources,
  binding,
  agent,
} from "./harness.ts";

const managedParent = { env: "1", pane: "parent:p1", workspace: "parent-workspace" };
const coreChild = { address: "t7", parent: "t1", state: "live", labels: { "shepard.task": binding.taskId } };

test("Herdr targets each parent workspace and owns distinct root panes", async (t) => {
  const directory = join(await tempDir(t), "parent-session"),
    commands: string[][] = [],
    owned: string[] = [];
  const endpoint = await listen(
    () => {},
    () => {},
  );
  t.after(() => endpoint.dispose());
  const launchBinding = { ...binding, endpoint: endpoint.path };
  const paneIds = ["returned:p9", "returned:p10", "returned:p11"];
  let created = 0;
  const command = async (args: string[]) => {
    commands.push(args);
    if (args[0] === "tab" && args[1] === "create") return { result: { root_pane: { pane_id: paneIds[created++] } } };
    if (args[0] === "agent") assert.equal(owned.at(-1), args[6], "claim root pane before agent start");
    return {};
  };
  const first = new Herdr(command, managedParent);
  const second = new Herdr(command, { env: "1", pane: "other-parent:p1", workspace: "other-workspace" });
  const launches = [
    { herdr: first, workspace: "parent-workspace" },
    { herdr: second, workspace: "other-workspace" },
    { herdr: first, workspace: "parent-workspace" },
  ];
  for (const [index, { herdr, workspace }] of launches.entries()) {
    const paneId = paneIds[index];
    const childBinding = { ...launchBinding, taskId: binding.taskId + index, sessionId: binding.sessionId + index };
    await herdr.open(
      {
        binding: childBinding,
        agent: {
          ...agent,
          instructions: "the installed instructions",
          tools: ["-write"],
        },
        cwd: "/project space",
        directory,
      },
      (resource) => owned.push(resource.id),
    );
    const slash = agent.model.indexOf("/");
    assert.deepEqual(commands.slice(index * 2), [
      [
        "tab",
        "create",
        "--cwd",
        "/project space",
        "--no-focus",
        "--env",
        "SHEPARD_BINDING=" + JSON.stringify(childBinding),
        "--env",
        "PI_PERMISSION_DELEGATION_REQUIRED=1",
        "--workspace",
        workspace,
      ],
      [
        "agent",
        "start",
        "shp-" + childBinding.taskId.slice(0, 24),
        "--kind",
        "pi",
        "--pane",
        paneId,
        "--",
        "--session-id",
        childBinding.sessionId,
        "--provider",
        agent.model.slice(0, slash),
        "--model",
        agent.model.slice(slash + 1),
        "--tools",
        ["-write", ...protocolTools.map((name) => "+" + name)].join(","),
        "--append-system-prompt",
        join(directory, childBinding.taskId + ".md"),
        "-e",
        fileURLToPath(new URL("../src/index.ts", import.meta.url)),
      ],
    ]);
  }
  const beforeClose = commands.length;
  for (const [index, { herdr }] of launches.entries())
    await herdr.close({ kind: "pane", id: owned[index], open: true }, binding.taskId);
  assert.deepEqual(
    commands.slice(beforeClose),
    paneIds.map((id) => ["pane", "close", id]),
  );
  assert.deepEqual(owned, paneIds);
  assert.ok(!commands.flat().includes("split"));
  assert.ok(!commands.flat().includes("parent:p1"));
  assert.ok(!commands.flat().join(" ").includes("assigned prompt"));
  assert.match(
    await readFile(join(directory, binding.taskId + "0.md"), "utf8"),
    /the installed instructions.*\n\nUse shepard_progress/,
  );
  await endpoint.dispose();
  assert.equal((await stat(directory)).mode & 0o777, 0o700);
  assert.equal((await stat(join(directory, binding.taskId + "0.md"))).mode & 0o777, 0o600);
  assert.match(await readFile(join(directory, binding.taskId + "0.md"), "utf8"), /installed instructions/);
});
for (const paneId of [undefined, "", 7])
  test("Herdr rejects root pane ID " + paneId + " before ownership or startup", async (t) => {
    const commands: string[][] = [],
      owned: string[] = [];
    const herdr = new Herdr(async (args) => {
      commands.push(args);
      return { result: { root_pane: { pane_id: paneId }, pane: { pane_id: "not-the-root" } } };
    }, managedParent);
    await assert.rejects(
      herdr.open({ binding, agent, cwd: ".", directory: await tempDir(t) }, (resource) => owned.push(resource.id)),
      { message: "Herdr tab creation did not return result.root_pane.pane_id" },
    );
    assert.deepEqual(owned, []);
    assert.deepEqual(
      commands.map((args) => args.slice(0, 2)),
      [["tab", "create"]],
    );
  });
for (const [failure, native, diagnostic] of [
  ["create", { code: 1 }, /command failed.*unconfirmed/],
  ["create", { code: "ENOENT" }, /herdr not found/],
  ["create", { killed: true }, /timed out.*unconfirmed/],
  ["start", {}, undefined],
] as const)
  test(
    "Herdr " + failure + " rejection (" + JSON.stringify(native) + ") neither falls back nor automatically closes",
    async (t) => {
      const commands: string[][] = [],
        owned: string[] = [];
      const error = new Error("native " + failure + " failed");
      const herdr = new Herdr(async (args) => {
        commands.push(args);
        if (args[1] === failure) {
          if (failure === "create") throw Object.assign(new Error(args.join(" ")), native);
          throw error;
        }
        return { result: { root_pane: { pane_id: "owned-root" } } };
      }, managedParent);
      await assert.rejects(
        herdr.open({ binding, agent, cwd: ".", directory: await tempDir(t) }, (resource) => owned.push(resource.id)),
        (actual: Error) => {
          if (!diagnostic) return actual === error;
          assert.match(actual.message, diagnostic);
          assert.doesNotMatch(actual.message, /SHEPARD_BINDING/);
          assert.equal(actual.cause, undefined);
          return true;
        },
      );
      assert.deepEqual(owned, failure === "create" ? [] : ["owned-root"]);
      assert.deepEqual(
        commands.map((args) => args.slice(0, 2)),
        failure === "create"
          ? [["tab", "create"]]
          : [
              ["tab", "create"],
              ["agent", "start"],
            ],
      );
      assert.deepEqual(commands[0].slice(-2), ["--workspace", "parent-workspace"]);
      if (failure === "start") {
        assert.equal(commands[1][6], owned[0]);
        await herdr.close({ kind: "pane", id: owned[0], open: true }, binding.taskId);
        assert.deepEqual(commands[2], ["pane", "close", "owned-root"]);
      }
    },
  );
for (const [label, error, retry] of [
  ["ordinary busy exit", busyError(), true],
  ["other exit code", busyError({ code: 2 }), false],
  ["string exit code", busyError({ code: "1" }), false],
  ["other native error", busyError({ stderr: '{"error":{"code":"pane_not_found"}}' }), false],
  ["missing stderr", busyError({ stderr: undefined }), false],
  ["malformed JSON", busyError({ stderr: '{"error":' }), false],
  ["JSON with trailing text", busyError({ stderr: '{"error":{"code":"agent_pane_busy"}} trailing' }), false],
  ["missing error code", busyError({ stderr: '{"error":{}}' }), false],
  ["null JSON", busyError({ stderr: "null" }), false],
  ["busy text", busyError({ stderr: "agent_pane_busy" }), false],
  ["invalid success JSON", new Error("Herdr returned invalid JSON"), false],
  ["transport failure", busyError({ code: "ENOENT" }), false],
  ["timeout", busyError({ code: "ETIMEDOUT", killed: true, signal: "SIGTERM" }), false],
  ["killed exit", busyError({ killed: true }), false],
  ["signalled exit", busyError({ signal: "SIGTERM" }), false],
  ["unclassifiable value", "agent_pane_busy", false],
] as const)
  test("Herdr start classification: " + label, async (t) => {
    const commands: string[][] = [];
    let starts = 0;
    const herdr = new Herdr(async (args) => {
      commands.push(args);
      if (args[0] === "tab") return { result: { root_pane: { pane_id: "owned-root" } } };
      if (++starts === 1) throw error;
      return {};
    }, managedParent);
    const opening = herdr.open({ binding, agent, cwd: ".", directory: await tempDir(t) }, () => {});
    if (retry) await opening;
    else await assert.rejects(opening, (actual) => actual === error);
    assert.equal(starts, retry ? 2 : 1);
    assert.equal(commands.filter((args) => args[0] === "tab").length, 1);
    assert.equal(commands.filter((args) => args[0] === "pane").length, 0);
  });
for (const scenario of [
  {
    name: "busy then success",
    advances: [1000, 1000, 0],
    ticks: [100, 100],
    timeouts: [35000, 33900, 32800],
    success: true,
  },
  { name: "persistent busy", advances: [17000, 17000, 800], ticks: [100, 100], timeouts: [35000, 17900, 800] },
  { name: "late timeout", advances: [34000, 900], ticks: [100], timeouts: [35000, 900], timeout: true },
  { name: "delay reaches deadline", advances: [34900], ticks: [100], timeouts: [35000] },
  { name: "delay capped by remaining budget", advances: [34950], ticks: [50], timeouts: [35000] },
  { name: "scheduling past deadline", advances: [0], ticks: [35001], timeouts: [35000] },
  { name: "sub-millisecond after command", advances: [34999.5], ticks: [], timeouts: [35000] },
  { name: "sub-millisecond after delay", advances: [34899.5], ticks: [100], timeouts: [35000] },
])
  test("Herdr shared start budget: " + scenario.name, async (t) => {
    const directory = await tempDir(t),
      commands: string[][] = [],
      owned: string[] = [],
      timeouts: number[] = [],
      entered = scenario.advances.map(() => deferred(t));
    let now = 0;
    t.mock.method(performance, "now", () => now);
    t.mock.timers.enable({ apis: ["setTimeout"] });
    let lastBusy: Error;
    const herdr = new Herdr(async (args, options) => {
      commands.push([...args]);
      if (args[0] === "tab") {
        assert.equal(options, undefined, "tab creation keeps its separate default bound");
        now += 20000;
        return { result: { root_pane: { pane_id: "owned-root" } } };
      }
      if (args[0] === "pane") {
        assert.equal(options, undefined, "explicit close keeps its default bound");
        return {};
      }
      assert.deepEqual(owned, ["owned-root"]);
      const index = timeouts.length;
      timeouts.push(options!.timeout);
      now += scenario.advances[index];
      entered[index].release();
      if (scenario.success && index === scenario.advances.length - 1) return {};
      lastBusy = busyError({
        message: "native busy attempt " + (index + 1),
        ...(scenario.timeout && index === 1 ? { killed: true, signal: "SIGTERM" } : {}),
      });
      throw lastBusy;
    }, managedParent);
    const opening = herdr.open({ binding, agent, cwd: ".", directory }, (resource) => owned.push(resource.id));
    const checked = scenario.success
      ? opening
      : assert.rejects(opening, (error: Error) => {
          if (scenario.timeout) assert.equal(error, lastBusy, "a late ambiguous timeout is never retried or wrapped");
          else {
            assert.match(error.message, /exhausted.*35-second budget/);
            assert.equal(error.cause, lastBusy);
            assert.match(error.message, new RegExp(lastBusy.message));
          }
          return true;
        });
    for (const [index, tick] of scenario.ticks.entries()) {
      await entered[index].gate;
      await new Promise<void>((resolve) => setImmediate(resolve));
      now += tick;
      t.mock.timers.tick(Math.min(100, tick));
    }
    await checked;
    assert.deepEqual(timeouts, scenario.timeouts);
    assert.ok(timeouts.every((timeout) => Number.isInteger(timeout) && timeout > 0));
    const starts = commands.filter((args) => args[0] === "agent");
    for (const args of starts) assert.deepEqual(args, starts[0], "reuse exact launch identity and configuration");
    assert.equal(commands.length, 1 + timeouts.length, "one tab, no replacement, split or automatic close");
    assert.deepEqual(owned, ["owned-root"]);
    await herdr.close({ kind: "pane", id: owned[0], open: true }, binding.taskId);
    assert.deepEqual(commands.at(-1), ["pane", "close", "owned-root"]);
  });
for (const when of ["before acquisition", "at ownership"])
  test("Herdr claims the pane but never starts after cancellation " + when, async (t) => {
    const controller = new AbortController(),
      reason = new Error("startup cancelled"),
      commands: string[][] = [],
      owned: string[] = [];
    if (when === "before acquisition") controller.abort(reason);
    const herdr = new Herdr(async (args) => {
      commands.push(args);
      return { result: { root_pane: { pane_id: "owned-root" } } };
    }, managedParent);
    await assert.rejects(
      herdr.open({ binding, agent, cwd: ".", directory: await tempDir(t), signal: controller.signal }, (resource) => {
        owned.push(resource.id);
        if (when === "at ownership") controller.abort(reason);
      }),
      (error) => error === reason,
    );
    assert.deepEqual(owned, ["owned-root"]);
    assert.deepEqual(
      commands.map((args) => args.slice(0, 2)),
      [["tab", "create"]],
    );
  });
for (const result of ["pending delay", "outstanding busy", "outstanding non-busy"])
  test("Herdr cancellation preserves reason and joins " + result, async (t) => {
    const directory = await tempDir(t),
      entered = deferred(t),
      command = deferred(t),
      controller = new AbortController(),
      reason = new Error("original cancellation reason"),
      failure = result === "outstanding non-busy" ? new Error("late native failure") : busyError();
    let starts = 0,
      settled = false;
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const herdr = new Herdr(async (args, options) => {
      if (args[0] === "tab") return { result: { root_pane: { pane_id: "owned-root" } } };
      starts++;
      assert.deepEqual(Object.keys(options!), ["timeout"], "no abort signal is passed to the subprocess");
      entered.release();
      if (result !== "pending delay") await command.gate;
      throw failure;
    }, managedParent);
    const opening = herdr.open({ binding, agent, cwd: ".", directory, signal: controller.signal }, () => {});
    const checked = assert
      .rejects(opening, (error) => error === (result === "outstanding non-busy" ? failure : reason))
      .then(() => {
        settled = true;
      });
    await entered.gate;
    await new Promise<void>((resolve) => setImmediate(resolve));
    controller.abort(reason);
    if (result !== "pending delay") {
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.equal(settled, false, "cancellation cannot abandon a handed-off command");
      command.release();
    }
    await checked; // In the delay case, settles without advancing the retry timer.
    t.mock.timers.runAll();
    assert.equal(starts, 1);
  });
for (const [label, caller] of [
  ["invalid Herdr environment", { ...managedParent, env: "0" }],
  ["missing pane", { ...managedParent, pane: "" }],
  ["absent workspace", { env: "1", pane: "parent:p1" }],
  ["empty workspace", { ...managedParent, workspace: "" }],
] as const)
  test("Herdr rejects parent identity with " + label, () => {
    const herdr = new Herdr(undefined, caller);
    assert.throws(() => herdr.checkParent(), /HERDR_WORKSPACE_ID/);
  });
test("Herdr open rejects an invalid parent even without preflight", async (t) => {
  const directory = join(await tempDir(t), "launch");
  const command = t.mock.fn(async () => ({}));
  const herdr = new Herdr(command, { ...managedParent, workspace: "" });
  await assert.rejects(
    herdr.open({ binding, agent, cwd: ".", directory }, () => assert.fail("unexpected ownership")),
    /HERDR_WORKSPACE_ID/,
  );
  assert.equal(command.mock.callCount(), 0);
  await assert.rejects(stat(directory), { code: "ENOENT" });
});
async function launchFixture(t: test.TestContext, prepend?: string[]) {
  return {
    pi: await mockPiPath(t, prepend),
    directory: await tempDir(t),
    tui: t.mock.fn(async () => ({ result: { root_pane: { pane_id: "p9" } } })),
  };
}
for (const [label, caller, host] of [
  ["core only", { terminal: "t1" }, "core"],
  ["TUI only", managedParent, "tui"],
  ["both", { ...managedParent, terminal: "t4" }, "core"],
  ["empty core ID", { ...managedParent, terminal: "" }, "tui"],
  ["neither", {}, "invalid"],
  ["partial TUI", { env: "1", pane: "parent:p1" }, "invalid"],
] as const)
  test("selects parent host: " + label, async (t) => {
    const prepend = [];
    if (label === "core only") {
      const notFile = await tempDir(t),
        notExecutable = await tempDir(t);
      await mkdir(join(notFile, "pi"));
      await writeFile(join(notExecutable, "pi"), "", { mode: 0o600 });
      prepend.push(notFile, notExecutable);
    }
    const { directory, pi, tui } = await launchFixture(t, prepend);
    const core = t.mock.fn(async (program: string, args: string[], input: string, timeout: number) => {
      assert.equal(program, "hc");
      assert.deepEqual(args, ["connect"]);
      assert.equal(timeout, 35_000);
      assert.ok(input.endsWith("\n"));
      assert.deepEqual(JSON.parse(input), {
        jsonrpc: "2.0",
        id: 1,
        method: "terminal.run",
        params: {
          argv: [
            pi,
            "--session-id",
            binding.sessionId,
            "--provider",
            "p",
            "--model",
            "m",
            "--tools",
            nativeTools(agent.tools),
            "--append-system-prompt",
            join(directory, binding.taskId + ".md"),
            "-e",
            fileURLToPath(new URL("../src/index.ts", import.meta.url)),
          ],
          cwd: "/project space",
          parent: "terminal" in caller ? caller.terminal : undefined,
          no_notify: true,
          labels: { "shepard.task": binding.taskId },
          env: { SHEPARD_BINDING: JSON.stringify(binding), PI_PERMISSION_DELEGATION_REQUIRED: "1" },
        },
      });
      return JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        result: { ...coreChild, parent: "terminal" in caller ? caller.terminal : undefined },
      });
    });
    const herdr = new Herdr(tui, caller, core);
    const owned: unknown[] = [];
    const open = () =>
      herdr.open({ binding, agent, cwd: "/project space", directory }, (resource) => owned.push(resource));
    if (host === "invalid") {
      assert.throws(() => herdr.checkParent(), /HC_TERMINAL_ID.*HERDR_WORKSPACE_ID/);
      await assert.rejects(open(), /HC_TERMINAL_ID.*HERDR_WORKSPACE_ID/);
    } else {
      herdr.checkParent();
      await open();
    }
    assert.equal(core.mock.callCount(), host === "core" ? 1 : 0);
    assert.equal(tui.mock.callCount(), host === "tui" ? 2 : 0);
    assert.deepEqual(
      owned,
      host === "invalid"
        ? []
        : [host === "core" ? { kind: "terminal", id: "t7", open: true } : { kind: "pane", id: "p9", open: true }],
    );
    if (host === "core") assert.ok((await stat(join(directory, binding.taskId + ".md"))).isFile());
  });
test("core does not run a terminal after cancellation before native handoff", async (t) => {
  const { directory, tui } = await launchFixture(t);
  const core = t.mock.fn(async () => assert.fail("unexpected native handoff"));
  const herdr = new Herdr(tui, { terminal: "t1" }, core);
  const reason = new Error("cancel before handoff");
  await assert.rejects(
    herdr.open({ binding, agent, cwd: ".", directory, signal: AbortSignal.abort(reason) }, () =>
      assert.fail("unexpected ownership"),
    ),
    (error) => error === reason,
  );
  assert.equal(core.mock.callCount(), 0);
  assert.equal(tui.mock.callCount(), 0);
});
for (const [label, result, openState, error] of [
  ["finished", { state: "finished", reason: null }, false, /not live/],
  ["malformed finished reason", { state: "finished", reason: 42 }, true, /malformed terminal state/],
  ["missing state", { state: undefined }, true, /malformed terminal state/],
  ["pending", { state: "finished", reason: "spawn_pending" }, true, /spawn is pending/],
  ["missing address", { address: undefined }, undefined, /no verifiable/],
  ["remote address", { address: "remote/t7" }, undefined, /no verifiable/],
  ["parent reused as child", { address: "t1" }, undefined, /no verifiable/],
  ["wrong parent", { parent: "t2" }, undefined, /no verifiable/],
  ["wrong label", { labels: { "shepard.task": "other" } }, undefined, /no verifiable/],
] as const)
  test("core launch validates " + label, async (t) => {
    const { directory, tui } = await launchFixture(t);
    const core = t.mock.fn(async () => JSON.stringify({ jsonrpc: "2.0", id: 1, result: { ...coreChild, ...result } }));
    const herdr = new Herdr(tui, { ...managedParent, terminal: "t1" }, core);
    const owned: unknown[] = [];
    await assert.rejects(
      herdr.open({ binding, agent, cwd: ".", directory }, (resource) => owned.push(resource)),
      error,
    );
    assert.deepEqual(owned, openState === undefined ? [] : [{ kind: "terminal", id: "t7", open: openState }]);
    assert.equal(core.mock.callCount(), 1);
    assert.equal(tui.mock.callCount(), 0);
  });
for (const [label, failure, diagnostic] of [
  ["missing pi", undefined, /Cannot find an executable pi/],
  ["missing hc", { code: "ENOENT" }, /hc not found/],
  ["timeout", { killed: true }, /timed out.*unconfirmed/],
  ["native spawn error", { kind: "spawn_failed" }, /spawn_failed/],
  ["invalid JSON", {}, /no valid JSON reply/],
  ["wrong envelope ID", { reply: { id: 2, result: coreChild } }, /unexpected reply/],
  ["ambiguous result and error", { reply: { result: coreChild, error: null } }, /unexpected reply/],
  ["null error only", { reply: { error: null } }, /unexpected reply/],
  ["absent result", { reply: {} }, /no terminal result/],
  ["unknown error kind", { kind: "unexpected_kind" }, /native RPC error/],
] as const)
  test("core reports " + label + " once without leaking its environment", async (t) => {
    const { directory, pi, tui } = await launchFixture(t);
    if (!failure) await unlink(pi);
    const core = t.mock.fn(async (_program: string, _args: string[], input: string) => {
      if (failure && "kind" in failure)
        return JSON.stringify({ jsonrpc: "2.0", id: 1, error: { message: input, data: failure } });
      if (failure && ("code" in failure || "killed" in failure)) throw Object.assign(new Error(input), failure);
      if (failure && "reply" in failure)
        return JSON.stringify(Object.assign({ jsonrpc: "2.0", id: 1, diagnostic: input }, failure.reply));
      return "unexpected stdout containing: " + input;
    });
    const herdr = new Herdr(tui, { ...managedParent, terminal: "t1" }, core);
    await assert.rejects(
      herdr.open({ binding, agent, cwd: ".", directory }, () => assert.fail("unexpected ownership")),
      (error: Error) => {
        assert.match(error.message, diagnostic);
        assert.doesNotMatch(String(error), /SHEPARD_BINDING|PERMISSION_DELEGATION_REQUIRED/);
        assert.equal(error.cause, undefined);
        return true;
      },
    );
    assert.equal(core.mock.callCount(), failure ? 1 : 0);
    assert.equal(tui.mock.callCount(), 0);
  });
test("core never searches the working directory for Pi when PATH is unset", async (t) => {
  const { directory, pi, tui } = await launchFixture(t);
  t.mock.method(process, "cwd", () => dirname(pi));
  delete process.env.PATH;
  const core = t.mock.fn(async () => assert.fail("must not launch project-local pi"));
  const herdr = new Herdr(tui, { terminal: "t1" }, core);
  await assert.rejects(
    herdr.open({ binding, agent, cwd: ".", directory }, () => assert.fail("unexpected ownership")),
    /Cannot find an executable pi/,
  );
  assert.equal(core.mock.callCount(), 0);
  assert.equal(tui.mock.callCount(), 0);
});
for (const mode of ["empty", "relative", "absolute"] as const)
  test("core resolves Pi with native " + mode + " PATH traversal", async (t) => {
    const { directory, pi, tui } = await launchFixture(t);
    const cwd = dirname(pi);
    let expectedPi = pi;
    if (mode === "empty") process.env.PATH = "";
    else {
      const releases = await tempDir(t);
      await mkdir(join(releases, "v1"));
      await mkdir(join(releases, "bin"));
      await mkdir(join(cwd, "bin"));
      await symlink(join(releases, "v1"), join(cwd, "current"), "dir");
      await writeFile(join(cwd, "bin", "pi"), "wrong Pi", { mode: 0o700 });
      expectedPi = join(releases, "bin", "pi");
      await writeFile(expectedPi, "expected Pi", { mode: 0o700 });
      process.env.PATH = (mode === "absolute" ? cwd + "/" : "") + "current/../bin";
    }
    t.mock.method(process, "cwd", () => cwd);
    const core = t.mock.fn(async (_program: string, _args: string[], input: string) => {
      const executable = JSON.parse(input).params.argv[0];
      assert.ok(isAbsolute(executable));
      assert.equal((await stat(executable)).ino, (await stat(expectedPi)).ino);
      return JSON.stringify({ jsonrpc: "2.0", id: 1, result: { ...coreChild, address: "t1b", reason: null } });
    });
    const herdr = new Herdr(tui, { terminal: "t1" }, core);
    const owned: unknown[] = [];
    await herdr.open({ binding, agent, cwd: "/different-child-cwd", directory }, (resource) => owned.push(resource));
    assert.deepEqual(owned, [{ kind: "terminal", id: "t1b", open: true }]);
    assert.equal(core.mock.callCount(), 1);
  });
test("core reports cancellation when Pi lookup fails after cancellation", async (t) => {
  const { directory, pi, tui } = await launchFixture(t);
  const controller = new AbortController(),
    cancelled = new Error("cancelled during lookup");
  const probe = t.mock.method(fs, "stat", async (path: string) => {
    assert.equal(path, pi);
    controller.abort(cancelled);
    throw new Error("missing Pi");
  });
  syncBuiltinESMExports();
  const core = t.mock.fn(async () => assert.fail("must not launch after cancellation"));
  try {
    const herdr = new Herdr(tui, { terminal: "t1" }, core);
    await assert.rejects(
      herdr.open({ binding, agent, cwd: ".", directory, signal: controller.signal }, () =>
        assert.fail("unexpected ownership"),
      ),
      (error) => error === cancelled,
    );
    assert.equal(probe.mock.callCount(), 1);
    assert.equal(core.mock.callCount(), 0);
  } finally {
    probe.mock.restore();
    syncBuiltinESMExports();
  }
});
for (const [entries, expected] of [
  [
    ["read", "grep"],
    ["read", "grep", ...protocolTools],
  ],
  [["-write"], ["read", "bash", "edit", ...protocolTools]],
  [[" -write "], ["read", "bash", "edit", ...protocolTools]],
  [["-write, +grep"], ["read", "bash", "edit", "grep", ...protocolTools]],
  [
    [" , -write, ", "", " \t"],
    ["read", "bash", "edit", ...protocolTools],
  ],
  [
    [" +grep ", "-write", ""],
    ["read", "bash", "edit", "grep", ...protocolTools],
  ],
  [
    [" read, grep ", ""],
    ["read", "grep", ...protocolTools],
  ],
  [["r*"], ["read", ...protocolTools]],
  [
    [" + ", " "],
    ["read", "bash", "edit", "write", ...protocolTools],
  ],
  [["-shepard_progress"], ["read", "bash", "edit", "write", ...protocolTools]],
  [["+shepard_progress"], ["read", "bash", "edit", "write", ...protocolTools]],
  [["", " , ", " "], protocolTools],
  [[], protocolTools],
  [["read", "-write"], null],
] as [string[], string[] | null][])
  test("native tool selection: " + JSON.stringify(entries), async (t) => {
    const directory = await tempDir(t),
      settings = SettingsManager.inMemory({
        defaultTools: ["read", "bash", "edit", "write"],
      });
    const customTools: ToolDefinition[] = protocolTools.map((name) => ({
      name,
      label: name,
      description: name,
      parameters: Type.Object({}),
      execute: async () => ({ content: [], details: undefined }),
    }));
    const native = parseArgs(["--tools", entries.join(",")]);
    const composed = parseArgs(["--tools", nativeTools(entries)]);
    assert.deepEqual(composed.diagnostics, native.diagnostics);
    const start = async (tools: string[]) => {
      const { session } = await createAgentSession({
        cwd: directory,
        agentDir: directory,
        settingsManager: settings,
        sessionManager: SessionManager.inMemory(directory),
        resourceLoader: await resources(directory, { settingsManager: settings }),
        tools,
        customTools,
      });
      t.after(() => session.dispose());
      return session;
    };
    const session = start(composed.tools ?? entries);
    if (expected === null) await assert.rejects(session, /mix/i);
    else {
      assert.deepEqual(native.diagnostics, []);
      const selected = (await session).getActiveToolNames().sort();
      assert.deepEqual(selected, [...expected].sort());
      const original = (await start(native.tools!)).getActiveToolNames().sort();
      assert.deepEqual(
        selected.filter((name) => !protocolTools.includes(name)),
        original.filter((name) => !protocolTools.includes(name)),
      );
    }
  });
test("composing protocol tools retains native CLI selection diagnostics", () => {
  for (const entries of [["read, -write"], ["read", " -write "], ["read,", "", " +grep "]]) {
    const native = parseArgs(["--tools", entries.join(",")]);
    assert.ok(native.diagnostics.length > 0);
    assert.deepEqual(parseArgs(["--tools", nativeTools(entries)]).diagnostics, native.diagnostics);
  }
});
function permissions(t: test.TestContext, load?: () => Promise<PermissionProvider>) {
  const fake = fakePi(binding),
    p = fakePermissions(binding),
    state = { ready: 0, waiting: false, errors: [] as string[] };
  const adapter = permissionBinding(
    fake.pi,
    binding,
    {
      initializing: () => {},
      ready: () => {
        state.ready++;
      },
      waiting: (active) => {
        state.waiting = active;
      },
      failed: (error) => state.errors.push(error),
    },
    load ?? (async () => p.provider),
  );
  t.after(() => adapter.dispose());
  return { fake, p, state, adapter };
}
const tick = () => new Promise((resolve) => setImmediate(resolve));
test("permission provider load failure is reported without readiness", async (t) => {
  const f = permissions(t, async () => {
    throw new Error("no package");
  });
  f.adapter.start(f.fake.ctx);
  await until(() => f.state.errors.length > 0);
  assert.deepEqual(f.state.errors, ["no package"]);
  assert.equal(f.state.ready, 0);
});
test("permission startup finds an already published service", async (t) => {
  const f = permissions(t);
  f.fake.pi.events.emit("permissions:ready", {});
  f.adapter.start(f.fake.ctx);
  await until(() => f.state.ready === 1);
  f.fake.pi.events.emit("permissions:ready", {});
  await tick();
  assert.equal(f.state.ready, 1);
});
test("permission startup waits for later service publication", async (t) => {
  let service: DelegationService | undefined;
  const f = permissions(t, async () => ({
    getPermissionsService: (id) => {
      assert.equal(id, binding.sessionId);
      return service;
    },
  }));
  f.fake.pi.events.emit("permissions:ready", {});
  f.adapter.start(f.fake.ctx);
  await tick();
  assert.equal(f.state.ready, 0);
  service = f.p.service;
  f.fake.pi.events.emit("permissions:ready", {});
  await until(() => f.state.ready === 1);
});
test("permission readiness waits for the delegation acknowledgement", async (t) => {
  const f = permissions(t),
    connect = f.p.service.connectDelegation;
  let release!: () => void;
  f.p.service.connectDelegation = (...args) =>
    new Promise((resolve, reject) => {
      release = () => {
        void connect(...args).then(resolve, reject);
      };
    });
  f.adapter.start(f.fake.ctx);
  await until(() => !!release);
  assert.equal(f.state.ready, 0);
  release();
  await until(() => f.state.ready === 1);
});
test("permission wait subscriptions follow the provider", async (t) => {
  const f = permissions(t);
  f.adapter.start(f.fake.ctx);
  await until(() => f.state.ready === 1);
  f.p.wait(true);
  assert.equal(f.state.waiting, true);
  f.p.wait(false);
  assert.equal(f.state.waiting, false);
});
test("replacement permission service failures do not fall back", async (t) => {
  let service: DelegationService;
  const f = permissions(t, async () => ({
    getPermissionsService: () => service,
  }));
  service = f.p.service;
  f.adapter.start(f.fake.ctx);
  await until(() => f.state.ready === 1);
  f.p.wait(true);
  assert.equal(f.state.waiting, true);
  service = {
    connectDelegation: async () => {
      throw new Error("provider failure");
    },
    subscribeDelegatedWaits: () => () => {},
  };
  f.fake.pi.events.emit("permissions:ready", {});
  await until(() => f.state.errors.length === 1);
  assert.match(f.state.errors[0], /provider failure/);
  assert.equal(f.state.waiting, false);
  f.adapter.dispose();
  f.fake.pi.events.emit("permissions:ready", {});
  assert.equal(f.state.ready, 1);
});
test("permission disposal ignores late provider loading", async (t) => {
  let publish!: (provider: PermissionProvider) => void;
  const f = permissions(
    t,
    () =>
      new Promise((resolve) => {
        publish = resolve;
      }),
  );
  f.adapter.start(f.fake.ctx);
  f.adapter.dispose();
  publish(f.p.provider);
  await tick();
  assert.equal(f.state.ready, 0);
  assert.deepEqual(f.state.errors, []);
});
for (const fault of [
  { ack: { capability: "wrong" } },
  { ack: { parentSessionId: "wrong" } },
  { ack: { childSessionId: "wrong" } },
  { remove: "connectDelegation" },
  { remove: "subscribeDelegatedWaits" },
] as const)
  test("permission activation rejects " + JSON.stringify(fault), async (t) => {
    const f = permissions(t);
    if (fault.remove) delete (f.p.service as Partial<DelegationService>)[fault.remove];
    else {
      const connect = f.p.service.connectDelegation;
      f.p.service.connectDelegation = async (...args) => ({
        ...(await connect(...args)),
        ...fault.ack,
      });
    }
    f.adapter.start(f.fake.ctx);
    await until(() => f.state.errors.length > 0 || f.state.ready > 0);
    assert.equal(f.state.ready, 0);
    assert.match(
      f.state.errors[0],
      fault.remove ? /lacks interactive-delegation-v1/ : /invalid delegation acknowledgement/,
    );
  });
