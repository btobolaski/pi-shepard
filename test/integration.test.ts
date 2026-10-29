import test from "node:test";
import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";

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
import { fakePi, fakePermissions, until, tempDir, resources, binding, agent } from "./harness.ts";

test("Herdr launches only the returned owned pane with native configuration", async (t) => {
  const directory = join(await tempDir(t), "parent-session"),
    commands: string[][] = [],
    owned: string[] = [];
  const endpoint = await listen(
    () => {},
    () => {},
  );
  t.after(() => endpoint.dispose());
  const launchBinding = { ...binding, endpoint: endpoint.path };
  const herdr = new Herdr(
    async (args) => {
      commands.push(args);
      return args[0] === "pane" && args[1] === "split" ? { result: { pane: { pane_id: "returned:p9" } } } : {};
    },
    { env: "1", pane: "parent:p1" },
  );
  await herdr.open(
    {
      binding: launchBinding,
      agent: {
        ...agent,
        instructions: "the installed instructions",
        tools: ["-write"],
      },
      cwd: "/project space",
      directory,
    },
    (id) => owned.push(id),
  );
  assert.deepEqual(owned, ["returned:p9"]);
  for (const value of [
    "--no-focus",
    "/project space",
    "PI_PERMISSION_DELEGATION_REQUIRED=1",
    "SHEPARD_BINDING=" + JSON.stringify(launchBinding),
  ])
    assert.ok(commands[0].includes(value));
  assert.ok(commands[1].includes("returned:p9"));
  assert.ok(commands[1].includes("--session-id"));
  assert.ok(!commands.flat().join(" ").includes("assigned prompt"));
  assert.match(
    await readFile(join(directory, binding.taskId + ".md"), "utf8"),
    /the installed instructions.*\n\nUse shepard_progress/,
  );
  await endpoint.dispose();
  assert.equal((await stat(directory)).mode & 0o777, 0o700);
  assert.equal((await stat(join(directory, binding.taskId + ".md"))).mode & 0o777, 0o600);
  assert.match(await readFile(join(directory, binding.taskId + ".md"), "utf8"), /installed instructions/);
  await herdr.close("returned:p9");
  assert.deepEqual(commands[2], ["pane", "close", "returned:p9"]);
});
test("Herdr rejects a non-string returned pane before claiming ownership", async (t) => {
  const herdr = new Herdr(async () => ({ result: { pane: { pane_id: 7 } } }), {
    env: "1",
    pane: "parent:p1",
  });
  const owned: string[] = [];
  await assert.rejects(
    herdr.open({ binding, agent, cwd: ".", directory: await tempDir(t) }, (id) => owned.push(id)),
    /result\.pane\.pane_id/,
  );
  assert.deepEqual(owned, []);
});
test("Herdr refuses launch outside a managed pane", async (t) => {
  const herdr = new Herdr(
    async () => {
      throw new Error("must not call");
    },
    { env: "0", pane: "" },
  );
  await assert.rejects(
    herdr.open({ binding, agent, cwd: ".", directory: await tempDir(t) }, () => {}),
    /Herdr-managed/,
  );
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
