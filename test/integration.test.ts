import test from "node:test";
import assert from "node:assert/strict";
import fs, { mkdir, readFile, stat, symlink, unlink, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import { inspect, isDeepStrictEqual } from "node:util";

import {
  createAgentSession,
  DefaultPackageManager,
  getPackageDir,
  parseArgs,
  ProjectTrustStore,
  SessionManager,
  SettingsManager,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

import { Catalog } from "../src/catalog.ts";
import { Herdr, nativeTools, protocolTools } from "../src/herdr.ts";
import { listen } from "../src/bridge.ts";
import { permissionBinding, type DelegationService, type PermissionProvider } from "../src/permissions.ts";
import { parseSessionName } from "../src/types.ts";
import {
  busyError,
  deferred,
  fakePi,
  fakePermissions,
  until,
  tempDir,
  testEnv,
  mockPiPath,
  resources,
  binding,
  agent,
  shepardEntry,
} from "./harness.ts";

const launchInput = { binding, agent, diagnostic: assert.fail, name: parseSessionName("Check parser tests") };
const managedParent = { env: "1", pane: "parent:p1", workspace: "parent-workspace" };
const coreChild = { address: "t7", parent: "t1", state: "live", labels: { "shepard.task": binding.taskId } };
const developmentExports = {
  PWD: "/parent shell",
  NIX_CFLAGS_COMPILE: "-O2 -I/project/include",
  SHEPARD_TEST_VALUE: "a value with spaces = kept",
  SHEPARD_TEST_EMPTY: "",
  PI_CODING_AGENT_DIR: "/parent pi config",
  PI_PACKAGE_DIR: "/parent pi package",
  TMUX: "parent-tmux",
  ZELLIJ: "parent-zellij",
};

test("Herdr targets each parent workspace and owns distinct root panes", async (t) => {
  for (const [key, value] of Object.entries(developmentExports)) testEnv(t, key, value);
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
        ...launchInput,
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
    const expectedCommands = [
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
        "--name",
        "Check parser tests",
        "--provider",
        agent.model.slice(0, slash),
        "--model",
        agent.model.slice(slash + 1),
        "--tools",
        ["-write", ...protocolTools.map((name) => "+" + name)].join(","),
        "--append-system-prompt",
        join(directory, childBinding.taskId + ".md"),
        "-e",
        shepardEntry,
      ],
    ];
    // Do not print command arguments if a regression adds inherited exports.
    assert.ok(isDeepStrictEqual(commands.slice(index * 2), expectedCommands), "unexpected TUI commands");
  }
  for (const [key, value] of Object.entries(developmentExports)) assert.equal(process.env[key], value, key);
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
      herdr.open({ ...launchInput, cwd: ".", directory: await tempDir(t) }, (resource) => owned.push(resource.id)),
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
        herdr.open({ ...launchInput, cwd: ".", directory: await tempDir(t) }, (resource) => owned.push(resource.id)),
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
    const opening = herdr.open({ ...launchInput, cwd: ".", directory: await tempDir(t) }, () => {});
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
    const opening = herdr.open({ ...launchInput, cwd: ".", directory }, (resource) => owned.push(resource.id));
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
    const [first, ...retries] = commands.filter((args) => args[0] === "agent");
    assert.ok(first);
    const argv = first.slice(first.indexOf("--") + 1);
    assert.deepEqual(argv.slice(0, 4), ["--session-id", binding.sessionId, "--name", "Check parser tests"]);
    for (const retry of retries) assert.deepEqual(retry, first, "reuse exact launch identity and configuration");
    assert.equal(commands.length, 1 + timeouts.length, "one tab, no replacement, split or automatic close");
    assert.deepEqual(owned, ["owned-root"]);
    await herdr.close({ kind: "pane", id: owned[0], open: true }, binding.taskId);
    assert.deepEqual(commands.at(-1), ["pane", "close", "owned-root"]);
  });
for (const when of ["during acquisition", "at ownership"])
  test("Herdr claims the pane but never starts after cancellation " + when, async (t) => {
    const controller = new AbortController(),
      reason = new Error("startup cancelled"),
      commands: string[][] = [],
      owned: string[] = [];
    const herdr = new Herdr(async (args) => {
      commands.push(args);
      if (when === "during acquisition") controller.abort(reason);
      return { result: { root_pane: { pane_id: "owned-root" } } };
    }, managedParent);
    await assert.rejects(
      herdr.open({ ...launchInput, cwd: ".", directory: await tempDir(t), signal: controller.signal }, (resource) => {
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
test("a pre-aborted snapshot never starts discovery or creates a task directory", async (t) => {
  const directory = join(await tempDir(t), "never-created");
  const abort = new Error("already cancelled");
  const unexpected = async () => assert.fail("unexpected discovery or handoff");
  const herdr = new Herdr(unexpected, managedParent, undefined, unexpected);
  await assert.rejects(
    herdr.open(
      {
        ...launchInput,
        agent: { ...agent, disabledExtensions: ["missing"] },
        cwd: ".",
        directory,
        signal: AbortSignal.abort(abort),
      },
      () => assert.fail("unexpected ownership"),
    ),
    (error) => error === abort,
  );
  await assert.rejects(stat(directory), { code: "ENOENT" });
});

for (const when of ["during discovery", "between notices", "after last notice"])
  test("snapshot cancellation " + when + " never creates a tab", async (t) => {
    const directory = join(await tempDir(t), "child"),
      entered = deferred(t),
      pending = deferred(t);
    const controller = new AbortController(),
      reason = new Error("snapshot cancelled");
    const command = t.mock.fn(async () => assert.fail("unexpected native handoff"));
    const herdr = new Herdr(command, managedParent, undefined, async () => {
      entered.release();
      await pending.gate;
      return [];
    });
    testEnv(t, "PI_PACKAGE_DIR");
    const diagnostic = t.mock.fn(() => controller.abort(reason));
    const opening = herdr.open(
      {
        ...launchInput,
        directory,
        cwd: directory,
        agent: { ...agent, disabledExtensions: when === "between notices" ? ["missing", "also-missing"] : ["missing"] },
        diagnostic,
        signal: controller.signal,
      },
      () => assert.fail("unexpected ownership"),
    );
    await entered.gate;
    if (when === "during discovery") controller.abort(reason);
    pending.release();
    await assert.rejects(opening, (error) => error === reason);
    assert.equal(diagnostic.mock.callCount(), when === "during discovery" ? 0 : 1);
    assert.equal(command.mock.callCount(), 0);
    await assert.rejects(stat(directory), { code: "ENOENT" });
  });

for (const phase of ["realpath", "stat", "mkdir"] as const)
  test("cancellation joins pending " + phase + " without starting later file checks", async (t) => {
    const directory = await tempDir(t),
      a = join(directory, "a.ts"),
      b = join(directory, "b.ts");
    await writeFile(a, "");
    await writeFile(b, "");
    testEnv(t, "PI_PACKAGE_DIR");
    const entered = deferred(t),
      held = deferred(t),
      controller = new AbortController();
    const reason = new Error("cancel preparation"),
      checks: string[] = [];
    const originalStat = fs.stat,
      originalRealpath = fs.realpath,
      originalMkdir = fs.mkdir;
    const heldPath = phase === "stat" ? await originalRealpath(a) : phase === "mkdir" ? directory : a;
    const check = async (kind: string, path: string) => {
      checks.push(`${kind}:${path}`);
      if (kind === phase && path === heldPath) {
        entered.release();
        await held.gate;
      }
    };
    const rp = t.mock.method(fs, "realpath", async (path: string) => {
      await check("realpath", path);
      return originalRealpath(path);
    });
    const st = t.mock.method(fs, "stat", async (path: string, options?: Parameters<typeof fs.stat>[1]) => {
      await check("stat", path);
      return originalStat(path, options);
    });
    const mk = t.mock.method(fs, "mkdir", async (path: string, options: Parameters<typeof fs.mkdir>[1]) => {
      await check("mkdir", path);
      return originalMkdir(path, options);
    });
    syncBuiltinESMExports();
    const command = t.mock.fn(async () => assert.fail("unexpected handoff"));
    try {
      const herdr = new Herdr(command, managedParent, undefined, async () =>
        [shepardEntry, a, b, "builtin:mcp"].map((path) => ({ path })),
      );
      const opening = herdr.open(
        {
          ...launchInput,
          directory,
          cwd: directory,
          agent: { ...agent, disabledExtensions: ["builtin:mcp"] },
          signal: controller.signal,
        },
        () => assert.fail("unexpected ownership"),
      );
      await entered.gate;
      assert.equal(checks.filter((s) => s === `realpath:${shepardEntry}`).length, 1);
      const before = [...checks];
      controller.abort(reason);
      held.release();
      await assert.rejects(opening, (e) => e === reason);
      assert.deepEqual(checks, before);
      assert.equal(command.mock.callCount(), 0);
    } finally {
      held.release();
      rp.mock.restore();
      st.mock.restore();
      mk.mock.restore();
      syncBuiltinESMExports();
    }
    await assert.rejects(stat(join(directory, binding.taskId + ".md")), { code: "ENOENT" });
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
    const opening = herdr.open({ ...launchInput, cwd: ".", directory, signal: controller.signal }, () => {});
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
    herdr.open({ ...launchInput, cwd: ".", directory }, () => assert.fail("unexpected ownership")),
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
async function inventoryFixture(t: test.TestContext) {
  const { directory, tui } = await launchFixture(t);
  const user = join(directory, "user"),
    cwd = join(directory, "project");
  await mkdir(user);
  await mkdir(join(cwd, ".pi/extensions"), { recursive: true });
  new ProjectTrustStore(user).set(cwd, true);
  const project = join(cwd, ".pi/extensions/project.ts");
  await writeFile(project, "export default () => {};");
  testEnv(t, "PI_PACKAGE_DIR");
  testEnv(t, "PI_OFFLINE");
  testEnv(t, "PI_CODING_AGENT_DIR", user);
  const core = t.mock.fn(async (_program: string, _args: string[], _input: string) =>
    JSON.stringify({ jsonrpc: "2.0", id: 1, result: coreChild }),
  );
  const herdr = new Herdr(tui, { terminal: "t1" }, core);
  const diagnostics: string[] = [];
  const catalog = new Catalog(user, () => {});
  await mkdir(join(user, "agents"));
  const launch = async (disabledExtensions?: string[]) => {
    await writeFile(join(user, "agents/test.json"), JSON.stringify({ ...agent, disabledExtensions }));
    await herdr.open(
      { ...launchInput, agent: await catalog.agent("test"), cwd, directory, diagnostic: (s) => diagnostics.push(s) },
      () => {},
    );
    return parseArgs(JSON.parse(core.mock.calls.at(-1)!.arguments[2]).params.argv.slice(1));
  };
  return { user, cwd, project, settings: join(user, "settings.json"), core, diagnostics, launch };
}

// Snapshot argv prefers the canonical file. Keep the original TMPDIR spelling in the inventory and selectors.
const expectedEntries = (...paths: string[]) =>
  Promise.all(paths.map((p) => (p.startsWith("builtin:") ? p : fs.realpath(p))));

test("snapshot resolves user filters before trusted project overrides", async (t) => {
  const { user, cwd, settings, launch, diagnostics } = await inventoryFixture(t);
  const pkg = join(user, "pkg"),
    excluded = join(user, "exclude.ts"),
    disabled = join(user, "disabled.ts");
  await mkdir(pkg);
  for (const path of [excluded, disabled, join(pkg, "keep.ts"), join(pkg, "sibling.ts")])
    await writeFile(path, "export default () => {};");
  await writeFile(join(pkg, "package.json"), JSON.stringify({ pi: { extensions: ["keep.ts", "sibling.ts"] } }));
  await writeFile(
    settings,
    JSON.stringify({
      extensions: [excluded, disabled, "-" + disabled, "+builtin:mcp"],
      packages: [{ source: pkg, extensions: ["keep.ts"] }],
    }),
  );
  await writeFile(join(cwd, ".pi/settings.json"), JSON.stringify({ extensions: ["-builtin:mcp"] }));
  const snapshot = await launch([excluded]);
  assert.equal(snapshot.noExtensions, true);
  assert.ok(snapshot.extensions!.includes("builtin:mcp"));
  assert.deepEqual(
    snapshot.extensions!.filter((s) => !s.startsWith("builtin:")),
    await expectedEntries(shepardEntry, join(pkg, "keep.ts")),
  );
  for (const list of [undefined, []]) {
    const ordinary = await launch(list);
    assert.equal(ordinary.noExtensions, undefined);
    assert.deepEqual(ordinary.extensions, [shepardEntry]);
  }
  assert.deepEqual(diagnostics, []);
});

test("an exact selector excludes a real package by its trimmed settings source", async (t) => {
  const f = await inventoryFixture(t),
    pkg = join(f.user, "pkg");
  await mkdir(pkg);
  await writeFile(join(pkg, "entry.ts"), "export default () => {};");
  await writeFile(join(pkg, "package.json"), JSON.stringify({ pi: { extensions: ["entry.ts"] } }));
  await writeFile(f.settings, JSON.stringify({ packages: ["  ./pkg  "] }));
  const snapshot = await f.launch([" ./pkg "]);
  assert.deepEqual(
    snapshot.extensions!.filter((s) => !s.startsWith("builtin:")),
    [shepardEntry],
  );
  assert.deepEqual(f.diagnostics, []);
});

test("Pi resolves uppercase URL schemes as local packages, not GitHub repositories", async (t) => {
  const f = await inventoryFixture(t),
    repo = "example/repo.ts";
  const sources = [`HTTPS://github.com/${repo}`, `SSH://git@github.com/${repo}`, `GIT://github.com/${repo}`];
  const files = sources.map((source) => join(f.user, source));
  for (const file of files) {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, "export default () => {};");
  }
  await writeFile(f.settings, JSON.stringify({ packages: sources }));
  const argv = await f.launch([repo]);
  assert.deepEqual(
    argv.extensions!.filter((p) => !p.startsWith("builtin:")).sort(),
    (await expectedEntries(shepardEntry, ...files)).sort(),
  );
  assert.equal(f.diagnostics.length, 1);
  assert.match(f.diagnostics[0], /unmatched/);
});

test("Pi reload retains launched membership; a new launch picks up newly enabled entries", async (t) => {
  const f = await inventoryFixture(t);
  const first = join(f.user, "one.ts"),
    next = join(f.user, "two.ts");
  for (const path of [first, next]) await writeFile(path, "export default () => {};");
  const enable = (...paths: string[]) => writeFile(f.settings, JSON.stringify({ extensions: paths }));
  const { builtInExtensions } = await import(pathToFileURL(join(getPackageDir(), "dist/extensions/index.js")).href);
  const load = async () => {
    const argv = await f.launch(["builtin:mcp"]);
    return resources(f.cwd, {
      extensionFactories: builtInExtensions,
      agentDir: f.user,
      settingsManager: SettingsManager.create(f.cwd, f.user, { projectTrusted: true }),
      noExtensions: argv.noExtensions,
      additionalExtensionPaths: argv.extensions,
    });
  };
  const paths = (loader: Awaited<ReturnType<typeof load>>) => {
    const { extensions, errors } = loader.getExtensions();
    assert.deepEqual(errors, []);
    return extensions.map((e) => e.path).filter((path) => !path.startsWith("builtin:"));
  };
  await enable(first);
  const original = await load();
  const initial = await expectedEntries(shepardEntry, first);
  assert.deepEqual(paths(original), initial);
  await enable(first, next);
  await original.reload();
  assert.deepEqual(paths(original), initial);
  assert.deepEqual(paths(await load()), await expectedEntries(shepardEntry, first, next));
});

const missing = "git:github.com/example/missing@v1";
test("a successful offline skip still launches the snapshot", async (t) => {
  const f = await inventoryFixture(t);
  await writeFile(f.settings, JSON.stringify({ packages: [missing] }));
  process.env.PI_OFFLINE = "1";
  const snapshot = await f.launch([missing]);
  assert.equal(snapshot.noExtensions, true);
  assert.ok(snapshot.extensions!.includes("builtin:mcp"));
  assert.ok(!snapshot.extensions!.includes(f.project));
  assert.equal(f.diagnostics.length, 1);
  assert.match(f.diagnostics[0], /test.*disabledExtensions\[0\].*unmatched/);
});

for (const [label, settings, error] of [
  ["missing source", JSON.stringify({ packages: [missing] }), /Missing Pi package source/],
  ["malformed settings", "{", /settings\.json.*invalid Pi settings JSON/],
  ["locked settings", "{}", /settings\.json.*cannot load Pi settings \(ELOCKED\)/],
  ["missing registry", "{}", /Unsupported Pi built-in registry: .*absent-sdk/],
] as const)
  test("snapshot stops before native launch: " + label, async (t) => {
    const f = await inventoryFixture(t);
    await writeFile(f.settings, settings);
    if (label === "locked settings") await mkdir(f.settings + ".lock");
    if (label === "missing registry") process.env.PI_PACKAGE_DIR = join(f.user, "absent-sdk");
    await assert.rejects(f.launch([missing]), error);
    assert.equal(f.core.mock.callCount(), 0);
    assert.deepEqual(f.diagnostics, []);
  });

test("unexpected resolver errors do not echo private SDK details", async (t) => {
  const f = await inventoryFixture(t);
  let code = "SYNTHETIC-MARKER";
  t.mock.method(DefaultPackageManager.prototype, "resolve", async () => {
    throw Object.assign(new Error("private SYNTHETIC-MARKER"), { code });
  });
  for (const [reported, expected] of [
    ["SYNTHETIC-MARKER", ""],
    ["EACCES", " (EACCES)"],
  ]) {
    code = reported;
    await assert.rejects(f.launch([missing]), {
      message: `Pi extension inventory resolution failed${expected}; check package sources in user settings`,
    });
  }
  assert.equal(f.core.mock.callCount(), 0);
});

test("snapshot rejects an invalid SDK built-in name", async (t) => {
  const f = await inventoryFixture(t);
  process.env.PI_PACKAGE_DIR = f.user;
  await mkdir(join(f.user, "dist/extensions"), { recursive: true });
  await writeFile(join(f.user, "dist/extensions/index.js"), 'export const builtInExtensions = [{name:" "}];');
  await assert.rejects(f.launch([missing]), /Unsupported Pi built-in registry: invalid built-in name/);
  assert.equal(f.core.mock.callCount(), 0);
});

test("native discovery never consults the snapshot registry", async (t) => {
  const f = await inventoryFixture(t);
  process.env.PI_PACKAGE_DIR = join(f.user, "absent-sdk");
  const ordinary = await f.launch([]);
  assert.equal(ordinary.noExtensions, undefined);
  assert.deepEqual(ordinary.extensions, [shepardEntry]);
});

type TestEntries = { path: string; source?: string }[];
function tuiSnapshot(t: test.TestContext, directory: string, Adapter = Herdr) {
  testEnv(t, "PI_PACKAGE_DIR");
  let entries: TestEntries;
  const tui = t.mock.fn(async (_args: string[]) => ({ result: { root_pane: { pane_id: "p9" } } }));
  const herdr = new Adapter(tui, managedParent, undefined, async () => entries);
  return {
    tui,
    launch: async (inventory: TestEntries, disabledExtensions: string[]) => {
      entries = inventory;
      const diagnostics: string[] = [];
      await herdr.open(
        {
          ...launchInput,
          agent: { ...agent, disabledExtensions },
          cwd: directory,
          directory,
          diagnostic: (s) => diagnostics.push(s),
        },
        () => {},
      );
      const argv = tui.mock.calls.at(-1)!.arguments[0];
      return { native: parseArgs(argv.slice(argv.indexOf("--") + 1)), diagnostics };
    },
  };
}

test("unrelated selectors and non-Git sources work without the SDK Git parser", async (t) => {
  const directory = await tempDir(t),
    { launch } = tuiSnapshot(t, directory);
  const withoutGit = join(directory, "without-git");
  await mkdir(join(withoutGit, "dist/utils"), { recursive: true });
  await symlink(join(getPackageDir(), "dist/utils/paths.js"), join(withoutGit, "dist/utils/paths.js"));
  process.env.PI_PACKAGE_DIR = withoutGit;
  const path = join(directory, "entry.ts"),
    source = "git:github.com/org/repo@v1",
    builtin = "builtin:mcp";
  await writeFile(path, "");
  for (const selector of [builtin, path, source]) {
    const { native, diagnostics } = await launch([{ path, source }, { path: builtin }], [selector]);
    assert.deepEqual(native.extensions, await expectedEntries(shepardEntry, selector === builtin ? path : builtin));
    assert.deepEqual(diagnostics, []);
  }
  for (const nonGit of ["npm:package", "GIT:github.com/org/repo"]) {
    const miss = await launch([{ path, source: nonGit }], ["org/repo"]);
    assert.deepEqual(miss.native.extensions, await expectedEntries(shepardEntry, path));
    assert.match(miss.diagnostics[0], /unmatched/);
  }
});

for (const [label, selector, error] of [
  ["missing Git parser", "org/repo", /cannot load dist\/utils\/git\.js for parseGitUrl/],
  ["invalid Git parser", "org/repo", /does not export parseGitUrl/],
  ["missing path normalizer", "builtin:mcp", /cannot load dist\/utils\/paths\.js for normalizePath/],
] as const)
  test("snapshot stops before native launch: " + label, async (t) => {
    const directory = await tempDir(t),
      { launch, tui } = tuiSnapshot(t, directory);
    process.env.PI_PACKAGE_DIR = directory;
    if (label === "invalid Git parser") {
      await mkdir(join(directory, "dist/utils"), { recursive: true });
      await writeFile(join(directory, "dist/utils/git.js"), "export const parseGitUrl = null;");
    }
    await assert.rejects(launch([{ path: shepardEntry, source: "git:github.com/org/repo" }], [selector]), error);
    assert.equal(tui.mock.callCount(), 0);
  });

test("snapshot matches source, file, builtin and GitHub repository before deduplication", async (t) => {
  const directory = await tempDir(t),
    { launch } = tuiSnapshot(t, directory);
  const first = join(directory, "one.ts"),
    second = join(directory, "two.ts"),
    link = join(directory, "protocol.ts");
  await writeFile(first, "");
  await writeFile(second, "");
  await symlink(shepardEntry, link);
  const pinned = "git:github.com/btobolaski/pi-ask-user@mine-0.17",
    repo = "btobolaski/pi-ask-user",
    builtin = "builtin:mcp";
  const cases: [string, string[], string[], ("required" | "unmatched")?, boolean?][] = [
    [pinned, [pinned], [builtin]],
    [pinned, [first], [second, builtin]],
    [pinned, [builtin], [first, second]],
    [pinned, [shepardEntry], [first, second, builtin], "required"],
    [pinned, [link], [first, second, builtin], "required", true],
    [pinned, [repo], [builtin], "required", true],
    [pinned.replace("pi-ask-user", "Pi-Ask-User"), ["BTOBOLASKI/pi-ask-user"], [builtin]],
    [`git:github.com/${repo}/sub@v1`, [repo + "/sub"], [first, second, builtin], "unmatched"],
  ];
  for (const source of [
    pinned,
    `git:git@github.com:${repo}.git@topic/ref`,
    `ssh://git@GITHUB.COM/${repo}.git`,
    `ssh://git@ssh.github.com:443/${repo}.git`,
    `ssh://git@github.com./${repo}.git`,
    `ssh://git@ssh.github.com:443/${repo.replace("pi-ask", "%70i-ask")}.git`,
    `git://github.com/${repo}`,
    `https://github.com/${repo}.git@v2`,
    `https://www.github.com/${repo}/tree/v1`,
    `https://github.com./${repo}/tree/v1`,
  ])
    cases.push([source, [repo, repo], [builtin]]);
  for (const source of [
    `https://gitlab.com/${repo}`,
    `ssh://git@ssh.github.com.example:443/${repo}.git`,
    `ssh://git@other.github.com:443/${repo}.git`,
    `ssh://git@github.com/${repo.replace("/", "%2F")}.git`,
    `https://github.com/${repo.replace("pi-ask", "%2570i-ask")}.git`,
    `git:github.com.example/${repo}`,
    pinned.replace("user@", "users@"),
  ])
    cases.push([source, [repo], [first, second, builtin], "unmatched"]);
  for (const [source, selectors, remaining, notice, discovered] of cases) {
    const records: TestEntries = [...(discovered ? [link] : []), first, second].map((path) => ({ path, source }));
    const { native, diagnostics } = await launch([...records, { path: builtin }], selectors);
    assert.equal(native.noExtensions, true);
    assert.deepEqual(native.extensions, await expectedEntries(shepardEntry, ...remaining), source);
    assert.equal(diagnostics.length, notice ? 1 : 0, source);
    if (notice) {
      assert.ok(diagnostics[0].includes(`${agent.name}: disabledExtensions[0]`));
      assert.match(diagnostics[0], new RegExp(notice));
      if (notice === "required") assert.doesNotMatch(diagnostics[0], /unmatched/);
    }
  }
});

test("hard-linked Shepard is required once; an independent copy stays optional", async (t) => {
  // Keep this installation and its hard link on one filesystem, even when TMPDIR is a separate mount.
  const directory = await fs.realpath(await tempDir(t));
  const src = join(directory, "src"),
    required = join(src, "index.ts"),
    alias = join(src, "alias.ts"),
    sibling = join(src, "copy.ts");
  await fs.cp(dirname(shepardEntry), src, { recursive: true });
  await symlink(join(dirname(shepardEntry), "../node_modules"), join(directory, "node_modules"));
  await fs.link(required, alias);
  await fs.copyFile(required, sibling);
  const { Herdr: Adapter } = await import(pathToFileURL(join(src, "herdr.ts")).href);
  const { launch } = tuiSnapshot(t, directory, Adapter);
  const source = "git:https://fixture:SYNTHETIC-CREDENTIAL-MARKER@example.invalid/org/package";
  const entries = [{ path: alias, source }, { path: sibling, source }, { path: "builtin:mcp" }];
  const retained = await launch(entries, ["builtin:mcp"]);
  assert.deepEqual(retained.native.extensions, [required, sibling]);
  assert.deepEqual(retained.diagnostics, []);
  const excluded = await launch(entries, [source]);
  assert.deepEqual(excluded.native.extensions, [required, "builtin:mcp"]);
  assert.deepEqual(excluded.diagnostics, [`${agent.name}: disabledExtensions[0]: Shepard protocol entry is required`]);
});

test("a protocol hard link outside a Unicode installation is not a launch path", async (t) => {
  const directory = await fs.realpath(await tempDir(t)),
    src = join(directory, "unicode\u00a0src"),
    required = join(src, "index.ts"),
    outside = join(directory, "outside.ts");
  await fs.cp(dirname(shepardEntry), src, { recursive: true });
  await symlink(join(dirname(shepardEntry), "../node_modules"), join(directory, "node_modules"));
  await fs.link(required, outside);
  const { Herdr: Adapter } = await import(pathToFileURL(join(src, "herdr.ts")).href);
  const { launch } = tuiSnapshot(t, directory, Adapter);
  const { native, diagnostics } = await launch([{ path: outside }], [outside]);
  assert.deepEqual(native.extensions, [required]);
  assert.match(diagnostics.join(""), /required/);
  testEnv(t, "SHEPARD_BINDING", JSON.stringify(binding));
  const { extensions, errors } = (
    await resources(directory, { additionalExtensionPaths: native.extensions })
  ).getExtensions();
  assert.deepEqual(errors, []);
  assert.deepEqual(
    extensions.map((e) => [e.resolvedPath, e.tools.has("shepard_complete")]),
    [[required, true]],
  );
});

test("adding a shorthand never broadens an exact package-source match", async (t) => {
  const directory = await tempDir(t),
    { launch } = tuiSnapshot(t, directory);
  const local = join(directory, "local.ts"),
    github = join(directory, "github.ts");
  await writeFile(local, "");
  await writeFile(github, "");
  // Kelvin sign case-folds to ASCII k, but this local source is not a GitHub shorthand.
  for (const [exact, other] of [
    ["K-org/repo", "git:github.com/k-org/repo"],
    ["ssh://git@github.com/org/repo.git", "ssh://git@github.com./org/%72epo.git"],
  ]) {
    const entries = [
      { path: local, source: exact },
      { path: github, source: other },
    ];
    for (const selectors of [[exact], [exact, "other/missing"]]) {
      const { native, diagnostics } = await launch(entries, selectors);
      assert.deepEqual(native.extensions, [shepardEntry, await fs.realpath(github)]);
      assert.equal(diagnostics.length, selectors.length - 1);
    }
  }
});

for (const [unicode, kind] of [
  ["alias", "file"],
  ["target", "file"],
  ["target", "directory"],
])
  test(`SDK imports the intended factory with a Unicode space in the ${kind} ${unicode}`, async (t) => {
    const directory = await fs.realpath(await tempDir(t)),
      { launch } = tuiSnapshot(t, directory);
    const odd = join(directory, "two\u00a0words.ts"),
      safe = join(directory, "retained.ts");
    const [alias, retained] = unicode === "alias" ? [odd, safe] : [safe, odd];
    const neighbor = join(directory, "two words.ts");
    const entry = (path: string) => (kind === "directory" ? join(path, "index.ts") : path);
    for (const [path, name] of [
      [retained, "retained"],
      [neighbor, "neighbor"],
    ]) {
      if (kind === "directory") await mkdir(path);
      await writeFile(entry(path), `export default pi => pi.registerCommand("${name}", {handler: async () => {}});`);
    }
    await symlink(retained, alias);
    const { native } = await launch([{ path: alias }, { path: neighbor }], [neighbor]);
    const loader = await resources(directory, {
      noExtensions: native.noExtensions,
      additionalExtensionPaths: native.extensions,
    });
    const { errors, extensions } = loader.getExtensions();
    assert.deepEqual(errors, []);
    assert.equal(extensions.filter((e) => e.resolvedPath === shepardEntry).length, 1);
    assert.deepEqual(
      extensions.filter((e) => e.commands.has("retained")).map((e) => e.resolvedPath),
      [entry(retained)],
    );
    assert.ok(extensions.every((e) => !e.commands.has("neighbor")));
  });

test("snapshot keeps a discovered alias when Pi would trim its canonical path", async (t) => {
  const f = await inventoryFixture(t);
  const user = await fs.realpath(f.user);
  const alias = join(user, "alias.ts");
  // The CLI trims trailing whitespace; Node can import the extensionless target with its literal NBSP.
  const target = join(user, "entry\u00a0");
  const neighbor = target.trimEnd();
  for (const [path, name] of [
    [target, "retained"],
    [neighbor, "neighbor"],
  ])
    await writeFile(path, `export default pi => pi.registerCommand("${name}", {handler: async () => {}});`);
  await symlink(target, alias);
  await writeFile(f.settings, JSON.stringify({ extensions: [alias] }));
  const argv = await f.launch(["builtin:mcp"]);
  const paths = argv.extensions!.filter((path) => !path.startsWith("builtin:"));
  assert.deepEqual(paths, [await fs.realpath(shepardEntry), alias]);
  const loader = await resources(f.cwd, { noExtensions: argv.noExtensions, additionalExtensionPaths: paths });
  const { errors, extensions } = loader.getExtensions();
  assert.deepEqual(errors, []);
  assert.deepEqual(
    extensions.flatMap((extension) => [...extension.commands.keys()]),
    ["retained"],
  );
});

for (const [layout, chosen] of [
  ["ambient Jiti alias", "index.js"],
  ["explicit main", "factory.js"],
  ["TypeScript index", "index.ts"],
  ["competing indexes", "index.js"],
  ["extensionless main with BOM", "factory.js"],
  ["auto-discovered nested directory", "factory.js"],
] as const)
  test("snapshot and native Pi load the same directory factory: " + layout, async (t) => {
    const f = await inventoryFixture(t);
    const pkg =
      layout === "auto-discovered nested directory" ? join(f.user, "extensions/outer/nested") : join(f.user, "pkg");
    await mkdir(pkg, { recursive: true });
    if (layout === "auto-discovered nested directory")
      await writeFile(join(dirname(pkg), "package.json"), JSON.stringify({ pi: { extensions: ["nested"] } }));
    else await writeFile(f.settings, JSON.stringify({ packages: [pkg] }));
    await writeFile(
      join(pkg, "package.json"),
      layout === "extensionless main with BOM"
        ? '\uFEFF{"main":"factory"}'
        : JSON.stringify(chosen === "factory.js" ? { main: chosen } : {}),
    );
    const imported = join(f.user, "imported");
    const command = (file: string) => "chosen-" + (file === "index.js" ? "js" : file);
    if (layout === "ambient Jiti alias") {
      const redirect = join(f.user, "redirect");
      await mkdir(redirect);
      await writeFile(join(redirect, "package.json"), '{"main":"main.js"}');
      await writeFile(
        join(redirect, "main.js"),
        `export default pi => pi.registerCommand("chosen-main", {handler: async () => {}});`,
      );
      testEnv(t, "JITI_ALIAS", JSON.stringify({ [pkg]: redirect }));
    }
    for (const file of layout === "competing indexes" ? [chosen, "index.ts"] : [chosen])
      await writeFile(
        join(pkg, file),
        `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(imported)}, "");
         export default pi => pi.registerCommand("${command(file)}", {handler: async () => {}});`,
      );

    const { builtInExtensions } = await import(pathToFileURL(join(getPackageDir(), "dist/extensions/index.js")).href);
    const argv = await f.launch(["builtin:mcp"]);
    await assert.rejects(stat(imported), { code: "ENOENT" });
    for (const args of [
      { noExtensions: false },
      { noExtensions: argv.noExtensions, additionalExtensionPaths: argv.extensions },
    ]) {
      const loader = await resources(f.cwd, {
        agentDir: f.user,
        settingsManager: SettingsManager.create(f.cwd, f.user, { projectTrusted: false }),
        extensionFactories: builtInExtensions,
        ...args,
      });
      const { errors, extensions } = loader.getExtensions();
      assert.deepEqual(errors, []);
      assert.deepEqual(
        extensions.flatMap((e) => [...e.commands.keys()]).filter((c) => c.startsWith("chosen-")),
        [command(chosen)],
      );
    }
    assert.deepEqual(
      argv.extensions!.filter((p) => !p.startsWith("builtin:")),
      await expectedEntries(shepardEntry, join(pkg, chosen)),
    );
  });

test("unrepresentable snapshot entries never reach Herdr", async (t) => {
  const directory = await tempDir(t),
    { launch, tui } = tuiSnapshot(t, directory);
  const trailing = join(directory, "entry.ts ");
  await writeFile(trailing, "");
  for (const [path, error] of [
    [trailing, /would normalize/],
    ["relative.ts", /absolute Pi extension entry/],
    [directory, /concrete entry file/],
  ] as const)
    await assert.rejects(launch([{ path }], ["other"]), error);
  assert.equal(tui.mock.callCount(), 0);
});

for (const [label, caller, host] of [
  ["core only", { terminal: "t1" }, "core"],
  ["TUI only", managedParent, "tui"],
  ["both", { ...managedParent, terminal: "t4" }, "core"],
  ["empty core ID", { ...managedParent, terminal: "" }, "tui"],
  ["neither", {}, "invalid"],
  ["partial TUI", { env: "1", pane: "parent:p1" }, "invalid"],
] as const)
  test("selects parent host: " + label, async (t) => {
    const { directory, tui } = await launchFixture(t);
    const parent = "terminal" in caller ? caller.terminal : undefined;
    const core = t.mock.fn(async (_program: string, _args: string[], _input: string) =>
      JSON.stringify({ jsonrpc: "2.0", id: 1, result: { ...coreChild, parent } }),
    );
    const herdr = new Herdr(tui, caller, core);
    const owned: unknown[] = [];
    const open = () =>
      herdr.open({ ...launchInput, cwd: "/project space", directory }, (resource) => owned.push(resource));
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
    if (host === "core") assert.equal(JSON.parse(core.mock.calls[0].arguments[2]).params.parent, parent);
  });

test("core forwards launch exports, except parent identity, in terminal.run env", async (t) => {
  const root = await tempDir(t);
  const projectBin = join(root, "project", "bin"),
    systemBin = join(root, "system", "bin");
  for (const bin of [projectBin, systemBin]) {
    await mkdir(bin, { recursive: true });
    await writeFile(join(bin, "tool"), "", { mode: 0o700 });
  }
  // Pi lookup must skip directories and non-executable files.
  await mkdir(join(projectBin, "pi"));
  await writeFile(join(systemBin, "pi"), "", { mode: 0o600 });
  const { directory, pi, tui } = await launchFixture(t, [projectBin, systemBin]);
  const excluded = `
    HC_TERMINAL_ID HC_TERMINAL_SOCKET HC_SCOPE HERDR_ENV HERDR_PANE_ID HERDR_TAB_ID HERDR_WORKSPACE_ID
    HERDR_SOCKET_PATH HERDR_STARTUP_CWD TERM COLORTERM TERM_PROGRAM TERM_PROGRAM_VERSION XTVERSION OSC7577_TOKEN
    PI_SESSION_ID PI_SESSION_FILE PI_PROVIDER PI_MODEL PI_REASONING_LEVEL PI_SUBAGENT_PARENT_SESSION PI_SCRATCHPAD_DIR
  `
    .trim()
    .split(/\s+/);
  const exports = {
    ...developmentExports,
    ...Object.fromEntries(excluded.map((key) => [key, "parent-" + key])),
    SHEPARD_BINDING: "stale parent binding",
    PI_PERMISSION_DELEGATION_REQUIRED: "0",
  };
  for (const [key, value] of Object.entries(exports)) testEnv(t, key, value);
  const expectedPath = [projectBin, systemBin, dirname(pi)].join(delimiter);
  const instructions = join(directory, binding.taskId + ".md");
  const core = t.mock.fn(async (_program: string, _args: string[], _input: string, _timeout: number) =>
    JSON.stringify({ jsonrpc: "2.0", id: 1, result: coreChild }),
  );
  await new Herdr(tui, { terminal: coreChild.parent }, core).open(
    { ...launchInput, cwd: "/project space", directory },
    () => {},
  );
  assert.equal(core.mock.callCount(), 1);
  assert.equal(tui.mock.callCount(), 0);
  const [program, args, input, timeout] = core.mock.calls[0].arguments;
  assert.equal(program, "hc");
  assert.ok(args.length === 1 && args[0] === "connect", "unexpected hc arguments");
  assert.equal(timeout, 35_000);
  assert.ok(input.endsWith("\n"));
  const {
    params: { env, ...params },
    ...envelope
  } = JSON.parse(input);
  const expectedRequest = {
    jsonrpc: "2.0",
    id: 1,
    method: "terminal.run",
    params: {
      argv: [
        pi,
        "--session-id",
        binding.sessionId,
        "--name",
        launchInput.name,
        "--provider",
        "p",
        "--model",
        "m",
        "--tools",
        nativeTools(agent.tools),
        "--append-system-prompt",
        instructions,
        "-e",
        shepardEntry,
      ],
      cwd: "/project space",
      parent: coreChild.parent,
      no_notify: true,
      labels: { "shepard.task": binding.taskId },
    },
  };
  // Do not print request data if a regression puts exports outside env.
  assert.ok(isDeepStrictEqual({ ...envelope, params }, expectedRequest), "unexpected terminal.run request outside env");
  assert.equal(env.PATH, expectedPath);
  for (const [key, value] of Object.entries(developmentExports)) assert.equal(env[key], value, key);
  for (const key of excluded) assert.equal(Object.hasOwn(env, key), false, key);
  assert.equal(env.SHEPARD_BINDING, JSON.stringify(binding));
  assert.equal(env.PI_PERMISSION_DELEGATION_REQUIRED, "1");
  assert.equal(process.env.PATH, expectedPath);
  for (const [key, value] of Object.entries(exports)) assert.equal(process.env[key], value, key);
  assert.ok((await stat(instructions)).isFile());
});
test("core does not run a terminal after cancellation before native handoff", async (t) => {
  const { directory, tui } = await launchFixture(t);
  const core = t.mock.fn(async () => assert.fail("unexpected native handoff"));
  const herdr = new Herdr(tui, { terminal: "t1" }, core);
  const reason = new Error("cancel before handoff");
  await assert.rejects(
    herdr.open({ ...launchInput, cwd: ".", directory, signal: AbortSignal.abort(reason) }, () =>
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
      herdr.open({ ...launchInput, cwd: ".", directory }, (resource) => owned.push(resource)),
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
    const credential = "synthetic-core-credential";
    testEnv(t, "SHEPARD_TEST_CREDENTIAL", credential);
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
      herdr.open({ ...launchInput, cwd: ".", directory }, () => assert.fail("unexpected ownership")),
      (error: Error) => {
        assert.ok(diagnostic.test(error.message), "unexpected core failure category");
        assert.ok(!/SHEPARD_BINDING|PERMISSION_DELEGATION_REQUIRED/.test(String(error)), "launch identity in error");
        assert.ok(!inspect(error, { depth: null }).includes(credential), "inherited credential in error");
        assert.ok(error.cause === undefined, "native cause must not be exposed");
        return true;
      },
    );
    assert.equal(core.mock.callCount(), failure ? 1 : 0);
    assert.equal(tui.mock.callCount(), 0);
    if (failure) {
      const [program, args, input] = core.mock.calls[0].arguments;
      const { argv, env } = JSON.parse(input).params;
      assert.ok(env.SHEPARD_TEST_CREDENTIAL === credential, "credential must reach core via env");
      assert.ok(!JSON.stringify([program, args]).includes(credential), "inherited credential in hc arguments");
      assert.ok(!JSON.stringify(argv).includes(credential), "inherited credential in Pi arguments");
    }
  });
test("core never searches the working directory for Pi when PATH is unset", async (t) => {
  const { directory, pi, tui } = await launchFixture(t);
  t.mock.method(process, "cwd", () => dirname(pi));
  delete process.env.PATH;
  const core = t.mock.fn(async () => assert.fail("must not launch project-local pi"));
  const herdr = new Herdr(tui, { terminal: "t1" }, core);
  await assert.rejects(
    herdr.open({ ...launchInput, cwd: ".", directory }, () => assert.fail("unexpected ownership")),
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
    // Change PATH after lookup reads it, before the executable is resolved.
    t.mock.method(process, "cwd", () => {
      if (mode === "relative") process.env.PATH = "/changed-during-lookup";
      return cwd;
    });
    const core = t.mock.fn(async (_program: string, _args: string[], input: string) => {
      const executable = JSON.parse(input).params.argv[0];
      assert.ok(isAbsolute(executable));
      assert.equal((await stat(executable)).ino, (await stat(expectedPi)).ino);
      return JSON.stringify({ jsonrpc: "2.0", id: 1, result: { ...coreChild, address: "t1b", reason: null } });
    });
    const herdr = new Herdr(tui, { terminal: "t1" }, core);
    const owned: unknown[] = [];
    await herdr.open({ ...launchInput, cwd: "/different-child-cwd", directory }, (resource) => owned.push(resource));
    assert.deepEqual(owned, [{ kind: "terminal", id: "t1b", open: true }]);
    assert.equal(core.mock.callCount(), 1);
    if (mode === "relative")
      assert.equal(JSON.parse(core.mock.calls[0].arguments[2]).params.env.PATH, "current/../bin");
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
      herdr.open({ ...launchInput, cwd: ".", directory, signal: controller.signal }, () =>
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
