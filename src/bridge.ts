import { createServer, createConnection, type Socket } from "node:net";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createBirpc, type BirpcReturn } from "birpc";
import split from "split2";
import { Ajv } from "ajv";
import { Type, type Static } from "typebox";
import { activities, errorText } from "./types.ts";

const text = Type.String();
const schemas = {
  hello: Type.Object({ parentSessionId: text, taskId: text, sessionId: text }, { additionalProperties: false }),
  initializing: Type.Object({}, { additionalProperties: false }),
  ready: Type.Object({ model: text, cwd: text, sessionFile: text }, { additionalProperties: false }),
  startupError: Type.Object({ error: text }, { additionalProperties: false }),
  activity: Type.Object({ activity: Type.Enum(activities) }, { additionalProperties: false }),
  progress: Type.Object({ message: text }, { additionalProperties: false }),
  ask: Type.Object({ questionId: text, question: text }, { additionalProperties: false }),
  cancelQuestion: Type.Object({ questionId: text }, { additionalProperties: false }),
  complete: Type.Object({ response: text }, { additionalProperties: false }),
  failure: Type.Object({ error: text }, { additionalProperties: false }),
  interrupted: Type.Object({}, { additionalProperties: false }),
  exiting: Type.Object({}, { additionalProperties: false }),
  shutdown: Type.Object({}, { additionalProperties: false }),
  assign: Type.Object({ prompt: text }, { additionalProperties: false }),
  guidance: Type.Object({ message: text }, { additionalProperties: false }),
  reply: Type.Object({ questionId: text, message: text }, { additionalProperties: false }),
  abort: Type.Object({}, { additionalProperties: false }),
};
type Methods = {
  [K in keyof typeof schemas]: (input: Static<(typeof schemas)[K]>) => unknown;
};
export type ParentMethods = Pick<
  Methods,
  | "hello"
  | "initializing"
  | "ready"
  | "startupError"
  | "activity"
  | "progress"
  | "ask"
  | "cancelQuestion"
  | "complete"
  | "failure"
  | "interrupted"
  | "exiting"
>;
export type ChildMethods = Pick<Methods, "assign" | "guidance" | "reply" | "cancelQuestion" | "abort" | "shutdown">;
export type Binding = {
  endpoint: string;
  taskId: string;
  parentSessionId: string;
  sessionId: string;
  agentName: string;
  model: string;
};
const ajv = new Ajv();
const validators = Object.fromEntries(Object.entries(schemas).map(([name, schema]) => [name, ajv.compile(schema)]));
/** Full socket pathname budget in bytes: macOS has a 104-byte sun_path including the NUL terminator. */
export const MAX_SOCKET_PATH_BYTES = 103;
export const MAX_RECORD = 1024 * 1024;
export type Channel<R extends object> = {
  rpc: BirpcReturn<R>;
  closed: Promise<void>;
  dispose(): void;
};

/**
 * Fixed socket/JSON glue; birpc alone owns dispatch, pending calls and their deadlines.
 * Optional authorize(name) runs after payload validation and before every handler; throw to reject.
 */
export function socketRpc<R extends ParentMethods | ChildMethods>(
  socket: Socket,
  methods: Partial<Methods>,
  authorize?: (method: string) => void,
): Channel<R> {
  const lines = split({ maxLength: MAX_RECORD });
  const local = Object.create(null);
  for (const [name, fn] of Object.entries(methods))
    local[name] = (...args: unknown[]) => {
      if (args.length !== 1 || !validators[name](args[0]))
        throw new Error("Invalid Shepard operation payload: " + name);
      authorize?.(name);
      return (fn as (input: unknown) => unknown)(args[0]);
    };
  const fail = (error: unknown) => socket.destroy(error instanceof Error ? error : new Error(errorText(error)));
  let receive: (line: string) => void;
  const rpc = createBirpc<R>(local, {
    post: (data) => {
      if (socket.destroyed) throw new Error("Shepard endpoint disconnected");
      socket.write(data);
    },
    serialize: (message) => {
      const data = JSON.stringify(
        message.t === "s" && message.e ? { ...message, e: { message: errorText(message.e) } } : message,
      );
      if (Buffer.byteLength(data) > MAX_RECORD) throw new Error("Shepard record exceeds byte limit");
      return data + "\n";
    },
    deserialize: (line: string) => {
      // split2 bounds only the unfinished decoded tail, not a complete UTF-8 byte record.
      if (Buffer.byteLength(line) > MAX_RECORD) throw new Error("Shepard record exceeds byte limit");
      const message = JSON.parse(line);
      if (
        !message ||
        typeof message !== "object" ||
        (message.t !== "q" && message.t !== "s") ||
        (message.t === "q" && (typeof message.m !== "string" || !Array.isArray(message.a)))
      )
        throw new Error("Invalid Shepard RPC record");
      if (message.t === "s" && message.e) message.e = new Error(message.e.message ?? errorText(message.e));
      return message;
    },
    on: (fn) => {
      receive = (line) => {
        void Promise.resolve(fn(line)).catch(fail);
      };
      lines.on("data", receive);
    },
    off: () => {
      lines.off("data", receive);
    },
    // Keep birpc rejection semantics; only malformed input/listener failures close the socket.
  });
  const closed = new Promise<void>((resolve) =>
    socket.once("close", () => {
      rpc.$close(new Error("Shepard endpoint disconnected; inspect recorded state, do not replay"));
      lines.destroy();
      resolve();
    }),
  );
  socket.on("error", fail);
  lines.on("error", fail);
  socket.pipe(lines);
  return {
    rpc,
    closed,
    dispose: () => {
      rpc.$close(new Error("Shepard endpoint disconnected; inspect recorded state, do not replay"));
      socket.destroy();
    },
  };
}

/** Cancel only this caller's wait. The library retains ownership of the remote call. */
export async function waitFor<T>(pending: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return pending;
  let abort!: () => void;
  const cancelled = new Promise<never>((_resolve, reject) => {
    abort = () => reject(new Error("Shepard wait cancelled"));
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  });
  try {
    return await Promise.race([pending, cancelled]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

/** Allocate a private listener; the parent Runtime owns socket and temp-directory teardown. */
export async function listen(accept: (socket: Socket) => void, failed: (error: Error) => void) {
  const root = resolve(tmpdir());
  const prefix = "shp-";
  const filename = "child.sock";
  // mkdtemp will append six ASCII bytes to the prefix.
  const fits = Buffer.byteLength(join(root, prefix + "XXXXXX", filename)) <= MAX_SOCKET_PATH_BYTES;
  const directory = await mkdtemp(join(fits ? root : "/tmp", prefix));
  const path = join(directory, filename);
  const server = createServer(accept);
  const dispose = async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  };
  try {
    const listening = once(server, "listening");
    server.listen(path);
    await listening;
    server.on("error", failed);
    return { directory, path, dispose };
  } catch (error) {
    await dispose().catch((cleanup) => console.error("Shepard endpoint cleanup failed:", cleanup));
    throw error;
  }
}

/** Bind the child to its assigned parent before permission initialization or dispatch. */
export async function connect(
  binding: Binding,
  methods: ChildMethods,
  signal: AbortSignal,
): Promise<Channel<ParentMethods>> {
  signal.throwIfAborted();
  const socket = createConnection(binding.endpoint);
  const channel = socketRpc<ParentMethods>(socket, methods);
  try {
    await once(socket, "connect", { signal });
    await waitFor(
      channel.rpc.hello({
        taskId: binding.taskId,
        parentSessionId: binding.parentSessionId,
        sessionId: binding.sessionId,
      }),
      signal,
    );
    return channel;
  } catch (error) {
    channel.dispose();
    throw error;
  }
}
