import { basename, dirname, join } from "node:path";

import type { ExtensionAPI, ExtensionContext, SessionEntry, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { getAgentDir, truncateHead } from "@earendil-works/pi-coding-agent";
import { Type, type TSchema, type Static } from "typebox";
import { Catalog, defaultHome } from "./catalog.ts";
import { Runtime, HISTORY_TYPE, type Host } from "./runtime.ts";
import { Herdr } from "./herdr.ts";
import { childExtension } from "./child.ts";
import type { Binding } from "./bridge.ts";
import { errorText, isReference, jsonValue, terminal, type TaskDetail } from "./types.ts";

function catalogFor(ctx: ExtensionContext): Catalog {
  return new Catalog(defaultHome(), (name) => {
    const slash = name.indexOf("/");
    const model = ctx.modelRegistry.find(name.slice(0, slash), name.slice(slash + 1));
    if (!model || !ctx.modelRegistry.hasConfiguredAuth(model)) throw new Error("Configured model unavailable: " + name);
  });
}
const TRUNCATION_NOTICE = "\n[Payload truncated]";
/** Largest delay accepted by Node timers without overflow. */
const MAX_WAIT_MS = 2_147_483_647;

function inspectionReference(ctx: ExtensionContext): string {
  return (
    "Complete task records: " +
    (ctx.sessionManager.getSessionFile() ?? "(no native session file)") +
    " (customType " +
    HISTORY_TYPE +
    "). Use shepard_list / shepard_inspect."
  );
}
type Notice = Parameters<Host["notify"]>[0];
type PendingNotice = Omit<Notice, "question"> & { questionId: string | undefined };
function isShepardEntry(entry: SessionEntry): entry is Extract<SessionEntry, { type: "custom" }> & {
  customType: typeof HISTORY_TYPE;
} {
  return entry.type === "custom" && entry.customType === HISTORY_TYPE;
}
function visible(ctx: ExtensionContext, id: string): boolean {
  const sessionId = ctx.sessionManager.getSessionId();
  // ponytail: O(history) native scan; consider a memo only after measured latency and scope approval.
  return ctx.sessionManager
    .getBranch()
    .some(
      (entry) =>
        isShepardEntry(entry) &&
        isReference(entry.data) &&
        entry.data.taskId === id &&
        entry.data.parentSessionId === sessionId,
    );
}
export default function shepard(pi: ExtensionAPI): void {
  const encoded = process.env.SHEPARD_BINDING;
  if (encoded !== undefined) {
    let binding: Binding;
    try {
      binding = JSON.parse(encoded);
      if (
        !binding ||
        ["endpoint", "taskId", "parentSessionId", "sessionId", "agentName", "model"].some(
          (key) => typeof binding[key as keyof Binding] !== "string" || !binding[key as keyof Binding],
        )
      )
        throw new Error("missing launch identity field");
    } catch (error) {
      throw new Error("Invalid SHEPARD_BINDING launch identity", {
        cause: error,
      });
    }
    childExtension(pi, binding);
    return;
  }
  let runtime: Runtime | undefined;
  let inRun = false;
  const pending = new Map<string, PendingNotice>();
  let initializationFailure: { cause: unknown } | undefined;
  function active(): Runtime {
    if (!runtime)
      throw new Error(
        "Shepard parent session has not initialized" +
          (initializationFailure ? ": " + errorText(initializationFailure.cause) : ""),
        initializationFailure,
      );
    return runtime;
  }
  function handoff(ctx: ExtensionContext, notice: Notice | PendingNotice, triggerTurn: boolean): void {
    try {
      if (!visible(ctx, notice.taskId)) return;
      let payloadNotice: Notice = notice;
      if ("questionId" in notice) {
        const { taskId, status, questionId, progress } = notice;
        const question = questionId === undefined ? undefined : runtime?.pendingQuestion(taskId, questionId);
        // Put the question before progress so truncation keeps the question first.
        payloadNotice = { taskId, status, question, progress };
      }
      const task = structuredClone(payloadNotice);
      const payload = truncateHead(JSON.stringify(task, null, 2), { maxBytes: 4096 });
      const route = {
        taskId: task.taskId,
        status: task.status,
        questionId: task.question?.questionId,
      };
      pi.sendMessage(
        {
          customType: "shepard.notification",
          content:
            JSON.stringify(route) +
            "\n" +
            inspectionReference(ctx) +
            "\n" +
            payload.content +
            (payload.truncated ? TRUNCATION_NOTICE : ""),
          display: true,
          details: task,
        },
        { triggerTurn, deliverAs: triggerTurn ? "followUp" : "nextTurn" },
      );
    } catch (error) {
      ctx.ui.notify("Native Shepard notification failed: " + errorText(error), "error");
    }
  }
  function initialize(ctx: ExtensionContext): void {
    const history = () =>
      ctx.sessionManager.getBranch().flatMap((entry) => (isShepardEntry(entry) ? [entry.data] : []));
    const owner = new Runtime(
      {
        sessionId: ctx.sessionManager.getSessionId(),
        cwd: ctx.cwd,
        history,
        visible: (id) => visible(ctx, id),
        get instructionDirectory() {
          const file = ctx.sessionManager.getSessionFile();
          return file
            ? join(dirname(file), basename(file, ".jsonl"))
            : join(getAgentDir(), "sessions", ctx.sessionManager.getSessionId());
        },
        record: (task, initial) => {
          if (!initial && !visible(ctx, task.taskId)) return false;
          pi.appendEntry(HISTORY_TYPE, task);
          return true;
        },
        diagnostic: (message) => ctx.ui.notify(message, "error"),
        notify: (task, triggerTurn, event) => {
          if (runtime !== owner) return;
          // Pi can already be running while an earlier agent_start handler is awaiting.
          if (event === "outcome" && (inRun || ctx.signal)) {
            if (!visible(ctx, task.taskId)) return;
            const { question, ...outcome } = task;
            pending.set(task.taskId, { ...outcome, questionId: question?.questionId });
          } else handoff(ctx, task, triggerTurn);
        },
      },
      catalogFor(ctx),
      new Herdr(),
      history(),
    );
    runtime = owner;
  }
  function retire() {
    const previous = runtime;
    runtime = undefined;
    inRun = false;
    pending.clear();
    return previous?.dispose();
  }
  pi.on("session_start", async (_event, ctx) => {
    initializationFailure = undefined;
    try {
      await retire()?.catch((error) => {
        ctx.ui.notify("Previous Shepard runtime teardown failed: " + errorText(error), "error");
      });
      initialize(ctx);
    } catch (cause) {
      initializationFailure = { cause };
      throw cause;
    }
  });
  pi.on("session_tree", () => active().pump());
  pi.on("session_shutdown", retire);
  pi.on("agent_start", () => {
    inRun = true;
  });
  pi.on("agent_settled", (_event, ctx) => {
    inRun = false;
    const notices = [...pending.values()];
    pending.clear();
    for (const notice of notices) handoff(ctx, notice, true);
  });
  pi.on("before_agent_start", (_event, ctx) => {
    const tasks = runtime?.summaries();
    if (!tasks?.length) return;
    const payload = truncateHead(tasks.map((task) => JSON.stringify(task)).join("\n"), { maxBytes: 4096 });
    return {
      message: {
        customType: "shepard.reminder",
        content:
          "Delegated tasks: " +
          tasks.length +
          ". " +
          inspectionReference(ctx) +
          "\n" +
          payload.content +
          (payload.truncated ? TRUNCATION_NOTICE : ""),
        display: false,
      },
    };
  });
  function result(value: unknown, ctx: ExtensionContext) {
    jsonValue(value);
    const truncated = truncateHead(JSON.stringify(value, null, 2));
    const task = value && typeof value === "object" && "taskId" in value ? value : undefined;
    const route = task
      ? JSON.stringify({
          taskId: task.taskId,
          status: "status" in task ? task.status : undefined,
        })
      : "Shepard result";
    const text = truncated.truncated
      ? route +
        "\n" +
        (task || (value && typeof value === "object" && "tasks" in value)
          ? inspectionReference(ctx)
          : "Full value: native tool-result details / structuredContent.") +
        "\n" +
        truncated.content +
        TRUNCATION_NOTICE
      : truncated.content;
    return {
      content: [{ type: "text" as const, text }],
      details: value,
      structuredContent: value,
    };
  }
  function tool<S extends TSchema, T>(
    name: string,
    description: string,
    parameters: S,
    execute: (input: Static<S>, signal: AbortSignal | undefined, ctx: ExtensionContext) => Promise<T> | T,
    {
      returnedTasks,
      prepareArguments,
    }: {
      returnedTasks?: (value: T) => TaskDetail[];
      prepareArguments?: ToolDefinition<S>["prepareArguments"];
    } = {},
  ): void {
    pi.registerTool({
      name,
      label: name,
      description,
      parameters,
      prepareArguments,
      outputSchema: Type.Unknown(),
      executionMode: "parallel",
      async execute(_id, input, signal, _update, ctx) {
        const owner = runtime;
        const value = await execute(input, signal, ctx);
        // A cancelled detail read must not produce a result or consume an outcome notice.
        if (returnedTasks) signal?.throwIfAborted();
        const output = result(value, ctx);
        if (returnedTasks && runtime === owner) {
          for (const task of returnedTasks(value)) if (terminal(task)) pending.delete(task.taskId);
        }
        return output;
      },
    });
  }
  const ref = Type.Object({ taskId: Type.String() }, { additionalProperties: false });
  const startParameters = Type.Object(
    { agent: Type.String(), name: Type.String(), prompt: Type.String() },
    { additionalProperties: false },
  );
  tool(
    "shepard_start",
    "Start an installed agent in a native interactive Herdr child. Give its Pi session a short, non-sensitive name. Returns {taskId, initialName} on acceptance, not completion.",
    startParameters,
    (input) => active().start(input.agent, input.prompt, input.name),
    {
      prepareArguments(args) {
        // Pi can coerce non-strings during tool schema validation.
        if (args !== null && typeof args === "object" && "name" in args && typeof args.name !== "string")
          throw new Error("name must be a string");
        return args as Static<typeof startParameters>;
      },
    },
  );
  tool(
    "shepard_workflow",
    "Invoke a trusted installed workflow by name and JSON arguments.",
    Type.Object({ name: Type.String(), args: Type.Unknown() }, { additionalProperties: false }),
    async (input) => {
      jsonValue(input.args);
      return { taskId: await active().workflow(input.name, input.args) };
    },
  );
  tool(
    "shepard_list",
    "List this parent's visible task summaries, including task IDs and any recorded initial child names.",
    Type.Object({}, { additionalProperties: false }),
    () => ({ tasks: active().summaries() }),
  );
  tool(
    "shepard_inspect",
    "Inspect an owned task, explicit outcome, questions and native session references.",
    ref,
    (input) => active().get(input.taskId),
    { returnedTasks: (task) => [task] },
  );
  tool(
    "shepard_wait",
    "Wait for a selected outcome or pending question; timeout and turn cancellation do not stop tasks.",
    Type.Object(
      {
        taskIds: Type.Array(Type.String(), { minItems: 1 }),
        timeoutMs: Type.Integer({ minimum: 1, maximum: MAX_WAIT_MS }),
      },
      { additionalProperties: false },
    ),
    (input, signal) => active().wait(input.taskIds, input.timeoutMs, signal),
    { returnedTasks: ({ tasks }) => tasks },
  );
  tool(
    "shepard_send",
    "Submit native guidance to a connected owned child's existing session.",
    Type.Object({ taskId: Type.String(), message: Type.String() }, { additionalProperties: false }),
    (input) => active().send(input.taskId, input.message),
  );
  tool(
    "shepard_reply",
    "Reply to exactly one pending Shepard question, never a permission request.",
    Type.Object(
      {
        taskId: Type.String(),
        questionId: Type.String(),
        message: Type.String(),
      },
      { additionalProperties: false },
    ),
    (input) => active().reply(input.taskId, input.questionId, input.message),
  );
  tool(
    "shepard_interrupt",
    "Request native child abort; retain its pane or terminal and report unconfirmed controls.",
    ref,
    (input) => active().control(input.taskId, "interrupt"),
  );
  tool(
    "shepard_stop",
    "Stop unfinished work and workflow descendants without closing panes or terminals.",
    ref,
    (input) => active().control(input.taskId, "stop"),
  );
  tool(
    "shepard_close",
    "Explicitly close only the selected owned child pane or core terminal, preserving native history.",
    ref,
    (input) => active().control(input.taskId, "close"),
  );
  tool(
    "shepard_catalog",
    "List installed agents and trusted workflow data contracts.",
    Type.Object({}, { additionalProperties: false }),
    async (_input, _signal, ctx) => {
      const catalog = catalogFor(ctx);
      const [a, w] = await Promise.all([catalog.agents(), catalog.workflows()]);
      const value = {
        agents: [...a.agents.values()].map(({ name, description }) => ({
          name,
          description,
        })),
        workflows: [...w.workflows.values()].map(({ name, description, inputSchema, outputSchema }) => ({
          name,
          description,
          inputSchema,
          outputSchema,
        })),
        diagnostics: [...a.diagnostics, ...w.diagnostics],
      };
      return value;
    },
  );
}
