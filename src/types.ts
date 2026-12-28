import { Ajv } from "ajv";
import { Type, type TSchema } from "typebox";

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
/** Assert finite JSON values, plain objects, undecorated dense arrays and no cycles. */
export function jsonValue(value: unknown): asserts value is Json {
  const seen = new Set<object>();
  const visit = (v: unknown): void => {
    if (v === null || typeof v === "string" || typeof v === "boolean") return;
    if (typeof v === "number" && Number.isFinite(v)) return;
    if (typeof v !== "object" || !v || seen.has(v)) throw new Error("result is not JSON-compatible");
    if (!Array.isArray(v) && Object.getPrototypeOf(v) !== Object.prototype && Object.getPrototypeOf(v) !== null)
      throw new Error("result is not a plain JSON object");
    seen.add(v);
    if (Array.isArray(v)) {
      if (Reflect.ownKeys(v).length !== v.length + 1) throw new Error("result has extra array properties or holes");
      for (let i = 0; i < v.length; i++) {
        if (!Object.hasOwn(v, i)) throw new Error("result contains an array hole");
        visit(v[i]);
      }
    } else {
      if (Object.getOwnPropertySymbols(v).length) throw new Error("result has symbol keys");
      Object.values(v).forEach(visit);
    }
    seen.delete(v);
  };
  visit(value);
}
export const activities = ["working", "idle", "waiting_for_parent", "waiting_for_permission", "unknown"] as const;
export type Activity = (typeof activities)[number];
export type Cause = "interrupt" | "stop" | "close" | "coordinator_lost";
type Unfinished = { status: "queued" | "starting" | "running" };
type Unsuccessful = { status: "failed"; error: string } | { status: "stopped"; cause: Cause };
export type ChildOutcome = { status: "completed"; response: string } | Unsuccessful;
export type WorkflowOutcome = { status: "completed"; result: Json } | Unsuccessful;
export type Progress = { taskId: string; message: string; postTask: boolean };
export type Question = {
  taskId: string;
  questionId: string;
  question: string;
  postTask: boolean;
} & ({ state: "pending" } | { state: "replied"; reply: string } | { state: "cancelled" });
type Reference = {
  taskId: string;
  parentSessionId: string;
  diagnostic?: string;
};
export type OwnedResource = { kind: "pane" | "terminal"; id: string; open: boolean };
type ChildState = Reference & {
  kind: "child";
  parentTaskId?: string;
  agent: string;
  model: string;
  cwd: string;
  sessionId: string;
  readonly initialName?: SessionName;
  sessionFile?: string;
  pendingControl?: "interrupt" | "stop";
  resource?: OwnedResource;
} & (Unfinished | ChildOutcome);
type WorkflowState = Reference & { kind: "workflow"; name: string } & (Unfinished | WorkflowOutcome);
export type TaskState = ChildState | WorkflowState;
type Observations = {
  activity: Activity;
  questions: Question[];
  progress: Progress[];
};
export type ChildTask = ChildState & Observations & { connection: "connected" | "disconnected" | "unknown" };
export type WorkflowTask = WorkflowState & Observations;
export type Task = ChildTask | WorkflowTask;
export type TaskDetail = Task & { children: string[] };
export type TaskRecord =
  | TaskState
  | (Pick<Reference, "taskId" | "parentSessionId"> &
      ({ kind: "progress"; progress: Progress } | { kind: "question"; question: Question }));
export type TaskSummary = Pick<Reference, "taskId" | "parentSessionId"> & {
  activity: Activity;
} & ({ status: "queued" | "starting" | "running" | "completed" | "failed" } | { status: "stopped"; cause: Cause }) &
  (
    | {
        kind: "child";
        parentTaskId?: string;
        initialName?: SessionName;
        connection: ChildTask["connection"];
      }
    | { kind: "workflow" }
  );
export type RunOutcome = { taskId: string } & ChildOutcome;
export type SessionName = string & { readonly __sessionName: unique symbol };

export function parseSessionName(value: unknown): SessionName {
  if (typeof value !== "string" || !value.isWellFormed() || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(value))
    throw new Error("name must be a well-formed Unicode string without line breaks or control characters");
  const name = value.trim();
  if (!name || name.startsWith("-")) throw new Error("name must not be blank or start with '-'");
  return name as SessionName;
}

export interface WorkflowContext {
  signal: AbortSignal;
  run(key: string, input: { agent: string; prompt: string; name?: string | undefined }): Promise<RunOutcome>;
}
/** Validate only Shepard's replay payload, never Pi's or another extension's records. */
const text = Type.String({ minLength: 1 });
const reference = {
  taskId: text,
  parentSessionId: text,
  diagnostic: Type.Optional(Type.String()),
};
const progressSchema = Type.Object({
  taskId: text,
  message: Type.String(),
  postTask: Type.Boolean(),
});
const questionSchema = Type.Intersect([
  Type.Object({
    taskId: text,
    questionId: text,
    question: Type.String(),
    postTask: Type.Boolean(),
  }),
  Type.Union([
    Type.Object({ state: Type.Literal("pending") }),
    Type.Object({ state: Type.Literal("cancelled") }),
    Type.Object({ state: Type.Literal("replied"), reply: Type.String() }),
  ]),
]);
const outcomes = (completed: Record<string, TSchema>) =>
  Type.Union([
    Type.Object({
      status: Type.Union([Type.Literal("queued"), Type.Literal("starting"), Type.Literal("running")]),
    }),
    Type.Object({ status: Type.Literal("completed"), ...completed }),
    Type.Object({ status: Type.Literal("failed"), error: Type.String() }),
    Type.Object({
      status: Type.Literal("stopped"),
      cause: Type.Union([
        Type.Literal("interrupt"),
        Type.Literal("stop"),
        Type.Literal("close"),
        Type.Literal("coordinator_lost"),
      ]),
    }),
  ]);
const ajv = new Ajv({ strict: false, allErrors: true });
type ReplayRecord = TaskRecord & Partial<Pick<Task, "questions" | "progress">>;
const replayRecord = ajv.compile<ReplayRecord>(
  Type.Union([
    Type.Intersect([
      Type.Object({
        ...reference,
        kind: Type.Literal("child"),
        agent: text,
        model: text,
        cwd: text,
        sessionId: text,
        initialName: Type.Optional(Type.String()),
        parentTaskId: Type.Optional(text),
        sessionFile: Type.Optional(Type.String()),
        resource: Type.Optional(
          Type.Object(
            {
              kind: Type.Union([Type.Literal("pane"), Type.Literal("terminal")]),
              id: text,
              open: Type.Boolean(),
            },
            { additionalProperties: false },
          ),
        ),
        pendingControl: Type.Optional(Type.Union([Type.Literal("interrupt"), Type.Literal("stop")])),
        questions: Type.Optional(Type.Array(questionSchema)),
        progress: Type.Optional(Type.Array(progressSchema)),
      }),
      outcomes({ response: Type.String() }),
    ]),
    Type.Intersect([
      Type.Object({
        ...reference,
        kind: Type.Literal("workflow"),
        name: text,
        questions: Type.Optional(Type.Array(questionSchema)),
        progress: Type.Optional(Type.Array(progressSchema)),
      }),
      outcomes({ result: Type.Unknown() }),
    ]),
    Type.Object({
      ...reference,
      kind: Type.Literal("progress"),
      progress: progressSchema,
    }),
    Type.Object({
      ...reference,
      kind: Type.Literal("question"),
      question: questionSchema,
    }),
  ]),
);
export function parseRecord(value: unknown): ReplayRecord {
  if (!replayRecord(value)) throw new Error("Invalid Shepard replay record: " + ajv.errorsText(replayRecord.errors));
  if (Object.hasOwn(value, "initialName")) {
    try {
      if (value.kind !== "child" || parseSessionName(value.initialName) !== value.initialName)
        throw new Error("expected a trimmed child session name");
    } catch (cause) {
      throw new Error("Invalid Shepard replay record: initialName: " + errorText(cause), { cause });
    }
  }
  const foreign = (item: Pick<Progress, "taskId">) => item.taskId !== value.taskId;
  if (
    (value.kind === "progress" && foreign(value.progress)) ||
    (value.kind === "question" && foreign(value.question)) ||
    ((value.kind === "child" || value.kind === "workflow") &&
      (value.questions?.some(foreign) || value.progress?.some(foreign)))
  )
    throw new Error("Invalid Shepard replay record: inconsistent task identity");
  if (
    Object.hasOwn(value, "paneId") ||
    Object.hasOwn(value, "paneOpen") ||
    (value.kind !== "child" && Object.hasOwn(value, "resource"))
  )
    throw new Error("Invalid Shepard replay record: inconsistent resource identity");
  if (value.kind === "workflow" && value.status === "completed") {
    try {
      jsonValue(value.result);
    } catch (cause) {
      throw new Error("Invalid Shepard replay record: " + errorText(cause), { cause });
    }
  }
  return value;
}
/** Recognize only reference identity; full state validation belongs to replay. */
export function isReference(value: unknown): value is Pick<TaskState, "taskId" | "parentSessionId" | "kind"> {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    "taskId" in value &&
    typeof value.taskId === "string" &&
    value.taskId.length > 0 &&
    "parentSessionId" in value &&
    typeof value.parentSessionId === "string" &&
    value.parentSessionId.length > 0 &&
    "kind" in value &&
    (value.kind === "child" || value.kind === "workflow")
  );
}
/** Recognize terminal assignment outcomes, independent of native session activity. */
export function terminal(task: TaskState): boolean {
  return task.status === "completed" || task.status === "failed" || task.status === "stopped";
}
/** Convert a caught value to text for operator diagnostics. */
export function errorText(error: unknown): string {
  try {
    return error instanceof Error ? String(error.message) : String(error);
  } catch {
    return "Unprintable error";
  }
}
