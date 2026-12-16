import test from "node:test";
import assert from "node:assert/strict";
import { createConnection, Server, Socket } from "node:net";
import { once } from "node:events";
import { access, mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  connect,
  listen,
  socketRpc,
  waitFor,
  MAX_RECORD,
  MAX_SOCKET_PATH_BYTES,
  type ChildMethods,
  type ParentMethods,
} from "../src/bridge.ts";
import { fixture } from "./runtime-fixture.ts";
import { deferred, failOnceClose, captureServer, testEnv, until } from "./harness.ts";

const identity = {
  parentSessionId: "parent",
  taskId: "task",
  sessionId: "child",
  agentName: "test",
  model: "p/m",
};
const childMethods: ChildMethods = {
  assign: () => ({}),
  guidance: () => ({}),
  abort: () => ({}),
  shutdown: () => ({}),
  reply: () => ({}),
  cancelQuestion: () => ({}),
};
const parentCalls: { [K in Exclude<keyof ParentMethods, "hello">]: Parameters<ParentMethods[K]>[0] } = {
  initializing: {},
  ready: { model: "p/m", cwd: process.cwd(), sessionFile: "/native/stale.jsonl" },
  startupError: { error: "stale initialization" },
  activity: { activity: "unknown" },
  progress: { message: "stale progress" },
  ask: { questionId: "stale", question: "stale question" },
  cancelQuestion: { questionId: "stale" },
  complete: { response: "stale response" },
  failure: { error: "stale failure" },
  interrupted: {},
  exiting: {},
};
async function setup(t: test.TestContext, parentSessionId = "parent") {
  const f = await fixture(t, { delay: true });
  f.host.sessionId = parentSessionId;
  const id = await f.runtime.start("test", "assignment");
  await until(() => f.bindings.has(id));
  const binding = f.bindings.get(id)!;
  return {
    ...f,
    id,
    binding,
    directory: dirname(binding.endpoint),
    owner: { dispose: () => f.runtime.dispose(), connection: () => f.runtime.connection(id) },
    get received() {
      return f.runtime.get(id).progress.map((progress) => progress.message);
    },
  };
}
test("a child in another cwd uses its launch binding with relative TMPDIR", async (t) => {
  const f = await fixture(t, { delay: true });
  const original = process.cwd(),
    parent = await mkdtemp("/tmp/shp-test-"),
    childCwd = join(parent, "child");
  try {
    await mkdir(childCwd);
    await mkdir(join(parent, "tmp"));
    process.chdir(parent);
    testEnv(t, "TMPDIR", "tmp");
    f.host.cwd = childCwd;
    const id = await f.runtime.start("test", "cross-cwd assignment");
    await until(() => f.bindings.has(id));
    const child = f.children.get(id)!;
    process.chdir(childCwd);
    child.ctx.cwd = childCwd;
    await child.emit("session_start");
    await until(() => child.messages.length > 0 || child.diagnostics.length > 0);
    assert.deepEqual(child.messages, ["cross-cwd assignment"], child.diagnostics.join("; "));
    await f.complete(id);
    assert.equal(f.runtime.get(id).status, "completed");
  } finally {
    process.chdir(original);
    await f.runtime.dispose();
    await rm(parent, { recursive: true, force: true });
  }
});
for (const atLimit of [false, true])
  test(`two listeners route independently with TMPDIR ${atLimit ? "at" : "beyond"} the socket budget`, async () => {
    const fixtureRoot = await mkdtemp("/tmp/shp-test-");
    // Both candidates have the same character count. Only the multibyte root overflows before mkdtemp’s suffix.
    const before = fixtureRoot + "/";
    const after = "/shp-XXXXXX/child.sock"; // XXXXXX stands for the six ASCII bytes added by mkdtemp.
    const padding = MAX_SOCKET_PATH_BYTES - Buffer.byteLength(before) - Buffer.byteLength(after);
    const root = before + (atLimit ? "a" : "界").repeat(padding);
    const previous = process.env.TMPDIR;
    const listeners: Awaited<ReturnType<typeof listen>>[] = [];
    const messages: string[][] = [[], []];
    try {
      if (!atLimit) assert.ok(Buffer.byteLength(root) > 108); // Even Linux would truncate before the random suffix.
      await mkdir(root);
      process.env.TMPDIR = root;
      for (const inbox of messages) {
        listeners.push(
          await listen((socket) => {
            socket.once("data", (chunk) => {
              inbox.push(chunk.toString());
              socket.end();
            });
          }, assert.fail),
        );
      }
      for (const [i, listener] of listeners.entries()) {
        const socket = createConnection(listener.path);
        try {
          socket.end(String(i));
          await once(socket, "close");
        } finally {
          socket.destroy();
        }
      }
      for (const listener of listeners) {
        assert.equal(dirname(listener.directory), atLimit ? root : "/tmp");
        if (atLimit) assert.equal(Buffer.byteLength(listener.path), 103); // Pin the specified limit independently.
      }
      assert.deepEqual(messages, [["0"], ["1"]]);
      assert.equal(process.env.TMPDIR, root, "socket root selection must not change TMPDIR");
    } finally {
      if (previous === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = previous;
      try {
        await Promise.all(listeners.map((listener) => listener.dispose()));
        for (const listener of listeners) await assert.rejects(access(listener.directory), { code: "ENOENT" });
      } finally {
        await rm(fixtureRoot, { recursive: true, force: true });
      }
    }
  });
test("listener bind failure preserves its cause and removes the private directory", async (t) => {
  const failure = new Error("causal bind failure");
  let directory = "";
  t.mock.method(Server.prototype, "listen", function (this: Server, path: string) {
    directory = dirname(path);
    queueMicrotask(() => this.emit("error", failure));
    return this;
  });
  await assert.rejects(
    listen(
      () => {},
      () => {},
    ),
    (error) => error === failure,
  );
  await assert.rejects(access(directory), { code: "ENOENT" });
});
test("server-lifetime errors release the RPC binding and private directory", async (t) => {
  const server = captureServer(t),
    f = await setup(t);
  const peer = await connect(f.binding, childMethods, new AbortController().signal);
  t.after(() => peer.dispose());
  const failure = new Error("server lifetime fault");
  assert.doesNotThrow(() => server().emit("error", failure));
  await peer.closed;
  await f.owner.dispose();
  assert.match(f.runtime.get(f.id).diagnostic ?? "", /server lifetime fault/);
  await assert.rejects(access(f.directory), { code: "ENOENT" });
});
test("cleanup failure is not reported as another server disconnection", async (t) => {
  const server = captureServer(t),
    nativeClose = Server.prototype.close,
    f = await setup(t);
  failOnceClose(t, "cleanup fault");
  server().emit("error", new Error("server fault"));
  await until(() => f.diagnostics.length > 0);
  assert.match(f.runtime.get(f.id).diagnostic ?? "", /server fault/);
  assert.deepEqual(f.diagnostics, ["Shepard endpoint cleanup failed for task " + f.id + ": cleanup fault"]);
  const disposal = f.owner.dispose();
  try {
    await assert.rejects(disposal, /cleanup fault/);
  } finally {
    t.mock.method(f.runtime, "dispose", () => disposal.catch(() => {}));
    await new Promise<void>((resolve) => nativeClose.call(server(), () => resolve()));
  }
});
test("private endpoints bind identity and route duplex calls for two parents", async (t) => {
  const a = await setup(t),
    b = await setup(t, "other");
  assert.equal((await stat(a.directory)).mode & 0o777, 0o700);
  await assert.rejects(
    connect({ ...a.binding, parentSessionId: "other" }, childMethods, new AbortController().signal),
    /identity mismatch/,
  );
  let guidance = "";
  const pa = await connect(
    a.binding,
    {
      ...childMethods,
      guidance: ({ message }) => {
        guidance = message;
        return {};
      },
    },
    new AbortController().signal,
  );
  const pb = await connect(b.binding, childMethods, new AbortController().signal);
  t.after(() => {
    pa.dispose();
    pb.dispose();
  });
  assert.deepEqual(await pa.rpc.progress({ message: "A" }), { taskId: a.id, postTask: false });
  await pb.rpc.progress({ message: "B" });
  await a.owner.connection().guidance({ message: "native guidance" });
  assert.equal(guidance, "native guidance");
  assert.deepEqual(a.received, ["A"]);
  assert.deepEqual(b.received, ["B"]);
  const replacement = await connect(a.binding, childMethods, new AbortController().signal);
  t.after(() => replacement.dispose());
  await replacement.rpc.progress({ message: "replacement" });
  assert.equal(a.received.at(-1), "replacement");
  await assert.rejects(pa.rpc.progress({ message: "old binding" }), /disconnected|closed/);
  pa.dispose();
  await pa.closed;
  await a.owner.dispose();
  await a.owner.dispose();
  await assert.rejects(access(a.directory));
});
test("role method tables reject inherited methods and invalid application payloads with readable errors", async (t) => {
  const f = await setup(t),
    peer = await connect(f.binding, childMethods, new AbortController().signal);
  t.after(() => peer.dispose());
  for (const method of ["toString", "constructor", "__proto__", "abort"])
    await assert.rejects(peer.rpc.$callRaw({ method, args: [{}] }), /not found/);
  await assert.rejects(peer.rpc.progress({ message: 3 } as never), /Invalid Shepard operation payload: progress/);
  await assert.rejects(peer.rpc.exiting({ reason: "quit" } as never), /Invalid Shepard operation payload: exiting/);
  await assert.rejects(f.owner.connection().shutdown(null as never), /Invalid Shepard operation payload: shutdown/);
  const socket = createConnection(f.binding.endpoint);
  const candidate = socketRpc<ParentMethods>(socket, childMethods);
  t.after(() => candidate.dispose());
  await once(socket, "connect");
  for (const [method, payload] of Object.entries(parentCalls))
    await assert.rejects(candidate.rpc.$callRaw({ method, args: [payload] }), /launch identity is not bound/);
  assert.deepEqual(await peer.rpc.progress({ message: "still usable" }), { taskId: f.id, postTask: false });
});
test("socket invocation authorization covers handlers without individual guards", async (t) => {
  let allowed = false,
    input!: Socket;
  const handler = t.mock.fn(() => ({}));
  const checked: string[] = [];
  const listener = await listen(
    (socket) => {
      input = socket;
      socketRpc<ChildMethods>(socket, { hello: () => ({}), progress: handler, activity: handler }, (name) => {
        checked.push(name);
        if (name !== "hello" && !allowed) throw new Error("invocation denied");
      });
    },
    () => {},
  );
  t.after(async () => {
    input?.destroy();
    await listener.dispose();
  });
  const peer = await connect({ ...identity, endpoint: listener.path }, childMethods, new AbortController().signal);
  t.after(() => peer.dispose());
  await assert.rejects(peer.rpc.progress({ message: "denied" }), /invocation denied/);
  await assert.rejects(peer.rpc.activity({ activity: "unknown" }), /invocation denied/);
  assert.deepEqual(checked, ["hello", "progress", "activity"]);
  assert.equal(handler.mock.callCount(), 0);
  allowed = true;
  await peer.rpc.progress({ message: "allowed" });
  await peer.rpc.activity({ activity: "unknown" });
  assert.deepEqual(checked.slice(3), ["progress", "activity"]);
  assert.equal(handler.mock.callCount(), 2);
});
test("malformed JSON and oversized unfinished character tails close without dispatch", { timeout: 3000 }, async (t) => {
  const f = await setup(t);
  for (const input of [
    "{bad}\n",
    "null\n",
    JSON.stringify({ t: "q", m: "progress", a: null }) + "\n",
    "a".repeat(MAX_RECORD + 1),
  ]) {
    const socket = createConnection(f.binding.endpoint);
    socket.on("error", () => {});
    await once(socket, "connect");
    socket.write(input);
    await once(socket, "close");
  }
  assert.deepEqual(f.received, []);
});
test(
  "completed UTF-8 records are byte-bounded before parsing, even in one decoded chunk",
  { timeout: 3000 },
  async (t) => {
    let invoked = false,
      input!: Socket;
    const listener = await listen(
      (socket) => {
        input = socket;
        socketRpc<ChildMethods>(socket, {
          progress: () => {
            invoked = true;
          },
        });
      },
      () => {},
    );
    t.after(async () => {
      input?.destroy();
      await listener.dispose();
    });
    const socket = createConnection(listener.path);
    socket.on("error", () => {});
    await once(socket, "connect");
    const record = JSON.stringify({
      t: "q",
      m: "progress",
      a: [{ message: "€".repeat(MAX_RECORD / 2) }],
      i: "call",
    });
    assert.ok(record.length < MAX_RECORD);
    assert.ok(Buffer.byteLength(record) > MAX_RECORD);
    await until(() => !!input);
    // A parse sentinel makes a missing byte guard fail directly, rather than leaving an open connection.
    const parse = t.mock.method(JSON, "parse", () => {
      throw new Error("oversized record reached JSON.parse");
    });
    // Force one complete decoded chunk: split2.maxLength never sees an oversized unfinished tail here.
    input.emit("data", Buffer.from(record + "\n"));
    await once(socket, "close");
    assert.equal(parse.mock.callCount(), 0);
    assert.equal(invoked, false);
  },
);
test("outbound byte overflow rejects the call without handing an oversized record to the socket", async (t) => {
  const f = await setup(t),
    peer = await connect(f.binding, childMethods, new AbortController().signal);
  t.after(() => peer.dispose());
  const write = t.mock.method(Socket.prototype, "write");
  await assert.rejects(peer.rpc.progress({ message: "a".repeat(MAX_RECORD) }));
  assert.equal(write.mock.callCount(), 0);
  assert.deepEqual(f.received, []);
  assert.deepEqual(await peer.rpc.progress({ message: "still live" }), { taskId: f.id, postTask: false });
});
test("caller-wait cancellation leaves the remote call library-owned until its reply", async (t) => {
  const { gate, release } = deferred(t);
  let entered = false,
    input!: Socket;
  const listener = await listen(
    (socket) => {
      input = socket;
      socketRpc<ChildMethods>(socket, {
        hello: () => ({}),
        progress: () => {
          entered = true;
          return gate.then(() => "late reply");
        },
      });
    },
    () => {},
  );
  t.after(async () => {
    input?.destroy();
    await listener.dispose();
  });
  const peer = await connect({ ...identity, endpoint: listener.path }, childMethods, new AbortController().signal);
  t.after(() => peer.dispose());
  const pending = peer.rpc.progress({ message: "wait" }),
    controller = new AbortController();
  const waiting = waitFor(pending, controller.signal);
  await until(() => entered);
  controller.abort();
  await assert.rejects(waiting, /wait cancelled/);
  release();
  assert.equal(await pending, "late reply");
  assert.equal(peer.rpc.$closed, false);
});
test("disconnect releases completion acknowledgements without replaying recorded work", async (t) => {
  const f = await setup(t);
  let recorded: string | undefined;
  const record = f.host.record;
  t.mock.method(f.host, "record", (entry: Parameters<typeof record>[0], initial: boolean) => {
    const accepted = record(entry, initial);
    if (entry.kind === "child" && entry.status === "completed") {
      recorded = entry.response;
      void f.owner.dispose();
    }
    return accepted;
  });
  const peer = await connect(f.binding, childMethods, new AbortController().signal);
  t.after(() => peer.dispose());
  await assert.rejects(peer.rpc.complete({ response: "recorded" }), /disconnected|closed/);
  assert.equal(recorded, "recorded");
  await f.owner.dispose();
  recorded = undefined;
  await assert.rejects(peer.rpc.complete({ response: "never recorded" }), /disconnected|closed/);
  assert.equal(recorded, undefined);
});
test("validated reload replacement does not wait for the old close callback or yield to unidentified candidates", async (t) => {
  const server = captureServer(t);
  const f = await setup(t);
  let accepted!: Socket;
  server().once("connection", (socket) => {
    accepted = socket;
  });
  const old = await connect(f.binding, { ...childMethods, guidance: () => "old" }, new AbortController().signal);
  t.after(() => old.dispose());
  await old.rpc.ask({ questionId: "old", question: "Old consumer" });
  const writes = t.mock.method(accepted, "write");
  // Capture queued invocation targets, so transport closure cannot substitute for binding authorization.
  const stale = f.owner.connection().$functions;
  assert.deepEqual(
    Object.keys(stale)
      .filter((name) => name !== "hello")
      .sort(),
    Object.keys(parentCalls).sort(),
  );
  let releaseClose: (() => void) | undefined;
  const emit = accepted.emit;
  t.mock.method(accepted, "emit", function (this: Socket, event: string | symbol, ...args: unknown[]) {
    if (event === "close") {
      releaseClose = () => {
        Reflect.apply(emit, this, [event, ...args]);
      };
      return true;
    }
    return Reflect.apply(emit, this, [event, ...args]);
  });
  t.after(() => releaseClose?.());
  const silent = createConnection(f.binding.endpoint);
  t.after(() => silent.destroy());
  await once(silent, "connect");
  assert.equal(await f.owner.connection().guidance({ message: "still old" }), "old");
  await assert.rejects(
    connect({ ...f.binding, sessionId: "other" }, childMethods, new AbortController().signal),
    /identity mismatch/,
  );
  assert.equal(f.runtime.get(f.id).questions.find((question) => question.questionId === "old")?.state, "pending");
  const replacement = await connect(
    f.binding,
    { ...childMethods, guidance: () => "new" },
    new AbortController().signal,
  );
  t.after(() => replacement.dispose());
  await until(() => !!releaseClose);
  assert.equal(await f.owner.connection().guidance({ message: "before old close" }), "new");
  assert.equal(f.runtime.get(f.id).questions.find((question) => question.questionId === "old")?.state, "cancelled");
  assert.equal(f.runtime.get(f.id).activity, "unknown");
  assert.ok(
    writes.mock.calls.some((call) => {
      const record = String(call.arguments[0]);
      return record.includes("cancelQuestion") && record.includes('"questionId":"old"');
    }),
  );
  assert.deepEqual(
    f.history
      .filter((entry) => entry.kind === "question" && entry.question.questionId === "old")
      .map((entry) => entry.kind === "question" && entry.question.state),
    ["pending", "cancelled"],
  );
  await assert.rejects(f.runtime.reply(f.id, "old", "stale reply"), /Stale or unrelated question/);
  const before = f.runtime.get(f.id);
  for (const [method, payload] of Object.entries(parentCalls))
    await assert.rejects(
      async () => Reflect.apply(stale[method] as (input: unknown) => unknown, undefined, [payload]),
      /launch identity is not bound/,
    );
  assert.deepEqual(f.runtime.get(f.id), before);
  assert.deepEqual(await replacement.rpc.progress({ message: "current initialization traffic" }), {
    taskId: f.id,
    postTask: false,
  });
  await replacement.rpc.complete({ response: "accepted outcome" });
  await replacement.rpc.ask({ questionId: "new", question: "Replacement post-task consumer" });
  releaseClose!();
  await old.closed;
  assert.equal(await f.owner.connection().guidance({ message: "after old close" }), "new");
  const question = f.runtime.get(f.id).questions.find((entry) => entry.questionId === "new");
  assert.equal(question?.state, "pending");
  assert.equal(question?.postTask, true);
  await f.runtime.reply(f.id, "new", "current reply");
  assert.equal(f.runtime.get(f.id).questions.find((entry) => entry.questionId === "new")?.state, "replied");
});
