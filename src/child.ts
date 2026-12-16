import { randomUUID } from "node:crypto";
import type { AgentActivityOutcome, ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { connect, waitFor, type Binding, type Channel, type ParentMethods, type ChildMethods } from "./bridge.ts";
import { permissionBinding, loadPermissionProvider } from "./permissions.ts";
import { errorText, type Activity } from "./types.ts";

const completionReminderLimit = 3;

function protocolResult<T>(value: T) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(value) }],
    details: value,
  };
}

/** Wire the child protocol and wait for delegated permission readiness before dispatch. */
export function childExtension(pi: ExtensionAPI, binding: Binding, load = loadPermissionProvider): void {
  let ctx: ExtensionContext | undefined;
  let peer: Channel<ParentMethods> | undefined;
  let readiness: "initializing" | "ready" | "failed" = "initializing";
  let initializationFailure: { cause: unknown } | undefined;
  const lifetime = new AbortController();
  const questions = new Map<string, { resolve: (reply: string) => void; reject: (error: Error) => void }>();
  let nativeActivity: Activity = "unknown";
  let permissionWait = false;
  let remindersLeft = 0;
  let runAbortRequested = false;
  function disarmReminders(): void {
    remindersLeft = 0;
  }
  let failedEntryId: string | undefined;
  let boundaryOutcome: AgentActivityOutcome | undefined;
  function rejectQuestions(message: string): void {
    for (const question of questions.values()) question.reject(new Error(message));
    questions.clear();
  }
  function report(): void {
    if (!peer || lifetime.signal.aborted) return;
    const activity: Activity = permissionWait
      ? "waiting_for_permission"
      : questions.size
        ? "waiting_for_parent"
        : nativeActivity;
    void peer.rpc.activity({ activity }).catch(() => {});
  }
  function connection(): Channel<ParentMethods> {
    if (!peer || readiness !== "ready" || lifetime.signal.aborted)
      throw new Error(
        "Shepard child is not initialized or connected" +
          (initializationFailure ? ": " + errorText(initializationFailure.cause) : ""),
        initializationFailure,
      );
    return peer;
  }
  function submit(message: string) {
    connection();
    // API handoff is not acknowledgement of native acceptance or execution.
    pi.sendUserMessage(message, {
      deliverAs: "followUp",
      expandPromptTemplates: false,
    });
    return { submitted: true };
  }
  const methods: ChildMethods = {
    shutdown: () => {
      if (!ctx || lifetime.signal.aborted) throw new Error("Child session is unavailable");
      ctx.shutdown();
      return {};
    },
    assign: ({ prompt }) => {
      const result = submit(prompt);
      remindersLeft = completionReminderLimit;
      return result;
    },
    guidance: ({ message }) => submit(message),
    reply: ({ questionId, message }) => {
      const pending = questions.get(questionId);
      if (!pending) throw new Error("Question is not pending: " + questionId);
      questions.delete(questionId);
      pending.resolve(message);
      report();
      return { replied: true };
    },
    cancelQuestion: ({ questionId }) => {
      const pending = questions.get(questionId);
      questions.delete(questionId);
      pending?.reject(new Error("Shepard question cancelled"));
      report();
      return {};
    },
    abort: () => {
      if (!ctx) throw new Error("Child session is unavailable");
      rejectQuestions("Shepard native abort requested");
      ctx.abort();
      runAbortRequested = true;
      report();
      return {};
    },
  };
  const permissions = permissionBinding(
    pi,
    binding,
    {
      initializing: () => {
        readiness = "initializing";
        initializationFailure = undefined;
        if (peer && !lifetime.signal.aborted) void peer.rpc.initializing({}).catch(fail);
      },
      ready: () => {
        if (lifetime.signal.aborted || !ctx || !peer) return;
        const model = ctx.model;
        if (!model) {
          fail(new Error("Configured model unavailable at permission readiness"));
          return;
        }
        readiness = "ready";
        void peer.rpc
          .ready({
            model: model.provider + "/" + model.id,
            cwd: ctx.cwd,
            sessionFile: ctx.sessionManager.getSessionFile() ?? "",
          })
          .catch((error) => fail(error));
      },
      waiting: (active) => {
        if (permissionWait !== active)
          pi.events.emit("herdr:blocked", {
            active,
            label: "Waiting for human permission",
          });
        permissionWait = active;
        report();
      },
      failed: (error) => fail(error),
    },
    load,
  );
  function fail(error: unknown): void {
    if (lifetime.signal.aborted) return;
    disarmReminders();
    readiness = "failed";
    initializationFailure = { cause: error };
    const message = errorText(error);
    ctx?.ui.notify("Shepard initialization failed: " + message, "error");
    if (peer) void peer.rpc.startupError({ error: message }).catch(() => {});
  }
  function refuseIdentityChange(_event: unknown, context: ExtensionContext) {
    context.ui.notify(
      "Shepard child is bound to its launch session; switch/fork is unavailable. Same-session reload remains supported.",
      "warning",
    );
    return { cancel: true };
  }
  pi.on("session_before_switch", (event, context) => {
    if (event.reason === "resume" && event.targetSessionFile === context.sessionManager.getSessionFile()) return;
    return refuseIdentityChange(event, context);
  });
  pi.on("session_before_fork", refuseIdentityChange);
  pi.on("session_start", (_event, context) => {
    ctx = context;
    void (async () => {
      if (context.mode !== "tui") throw new Error("Shepard children require native interactive Pi, not RPC/print mode");
      if (context.sessionManager.getSessionId() !== binding.sessionId)
        throw new Error("Native child session identity does not match launch binding");
      peer = await connect(binding, methods, lifetime.signal);
      if (lifetime.signal.aborted) {
        peer.dispose();
        return;
      }
      void peer.closed.then(() => {
        disarmReminders();
        readiness = "failed";
        rejectQuestions("Shepard parent endpoint disconnected");
      });
      const model = context.model;
      if (
        !model ||
        model.provider + "/" + model.id !== binding.model ||
        !context.modelRegistry.hasConfiguredAuth(model)
      )
        throw new Error("Configured model unavailable or native model differs from launch: " + binding.model);
      permissions.start(context);
    })().catch(fail);
    // Never await a later permission provider's session_start.
  });
  pi.on("agent_start", () => {
    nativeActivity = "working";
    runAbortRequested = false;
    failedEntryId = undefined;
    boundaryOutcome = undefined;
    report();
  });
  pi.on("turn_end", ({ outcome, messageEntryId }) => {
    failedEntryId = outcome === "error" ? messageEntryId : undefined;
  });
  pi.on("session_before_compact", () => {
    nativeActivity = "working";
    report();
  });
  pi.on("session_compact", (event) => {
    if (event.reason === "manual") nativeActivity = "idle";
    report();
  });
  function interrupted(): void {
    disarmReminders();
    nativeActivity = "idle";
    rejectQuestions("Shepard native execution cancelled");
    if (peer && !lifetime.signal.aborted) void peer.rpc.interrupted({}).catch(() => {});
  }
  function nativeFailure(error: string): void {
    disarmReminders();
    if (peer && !lifetime.signal.aborted) void peer.rpc.failure({ error }).catch(() => {});
  }
  pi.on("session_compact_failed", (event) => {
    // Automatic compaction belongs to the agent run; manual compaction settles separately.
    if (event.reason !== "manual") return;
    nativeActivity = "idle";
    if (event.aborted) interrupted();
    else nativeFailure(event.errorMessage ?? "Native Pi compaction failed");
    report();
  });
  pi.on("agent_before_settle", (event, context) => {
    boundaryOutcome = event.outcome;
    // Other handlers can still continue an error boundary. Only settled failure or cancellation is terminal.
    // Pi owns the draft after this handler returns; a later handler's abort cannot retract it here.
    if (event.outcome !== "completed" || runAbortRequested || context.signal?.aborted) return;
    // Defer without spending: Pi's pending input includes passive notes as well as queued turns.
    if (!remindersLeft || event.continue || event.context.pendingMessages.length) return;
    // The draft itself supplies the model input; canContinue before injection may be false.
    remindersLeft--;
    return {
      entries: [
        ...event.entries,
        {
          type: "custom_message",
          customType: "shepard-completion-reminder",
          content: "Submit your final text response using shepard_complete.",
          display: true,
        },
      ],
      continue: true,
    };
  });
  pi.on("agent_settled", (event, context) => {
    nativeActivity = "idle";
    if (event.aborted) interrupted();
    else if (boundaryOutcome === "aborted")
      disarmReminders(); // Provider abort, not a session interrupt.
    else if (boundaryOutcome === "error") {
      // Later boundary handlers can omit the failed response. Only forward what Pi kept.
      const entry =
        failedEntryId === undefined
          ? undefined
          : context.sessionManager
              .buildSessionProjection()
              .entries.find(({ sourceEntry }) => sourceEntry.id === failedEntryId);
      const assistant = entry?.messages.find((message) => message.role === "assistant");
      nativeFailure(assistant?.errorMessage ?? "Native Pi execution settled with an error; inspect the child session");
    }
    report();
  });
  pi.on("session_shutdown", async (event) => {
    if (lifetime.signal.aborted) return;
    disarmReminders();
    if (event.reason !== "reload" && event.reason !== "resume" && peer) {
      try {
        if (event.reason === "quit") await peer.rpc.exiting({});
        else await peer.rpc.failure({ error: "Child session ended: " + event.reason });
      } catch {
        /* Endpoint loss is not proof of process exit. */
      }
    }
    lifetime.abort();
    permissions.dispose();
    rejectQuestions("Shepard child session shut down");
    peer?.dispose();
  });
  pi.registerTool({
    name: "shepard_progress",
    label: "Shepard progress",
    description: "Report progress to the owning parent; this does not complete the task.",
    parameters: Type.Object({ message: Type.String() }, { additionalProperties: false }),
    async execute(_id, input, signal) {
      signal?.throwIfAborted();
      const value = await waitFor(connection().rpc.progress(input), signal);
      return protocolResult(value);
    },
  });
  pi.registerTool({
    name: "shepard_ask",
    label: "Ask Shepard parent",
    description: "Block on an exact question reply from the owning parent. Not a permission request.",
    parameters: Type.Object({ question: Type.String() }, { additionalProperties: false }),
    executionMode: "parallel",
    async execute(_id, input, signal) {
      const current = connection();
      const questionId = randomUUID();
      let resolveReply!: (reply: string) => void, rejectReply!: (error: Error) => void;
      const reply = new Promise<string>((resolve, reject) => {
        resolveReply = resolve;
        rejectReply = reject;
      });
      void reply.catch(() => {});
      const abort = () => rejectReply(new Error("Shepard question cancelled"));
      signal?.throwIfAborted();
      questions.set(questionId, { resolve: resolveReply, reject: rejectReply });
      signal?.addEventListener("abort", abort, { once: true });
      report();
      const registration = current.rpc.ask({ questionId, ...input });
      try {
        // Domain cancellation releases this wait even while registration is outstanding.
        const record = (await Promise.race([registration, reply.then(() => registration)])) as {
          taskId: string;
          postTask: boolean;
        };
        const text = await reply;
        const value = {
          taskId: record.taskId,
          questionId,
          reply: text,
          postTask: record.postTask,
        };
        return protocolResult(value);
      } catch (error) {
        // A cancelled caller does not cancel registration: cancel its exact domain record after acknowledgement.
        void registration.then(() => current.rpc.cancelQuestion({ questionId })).catch(() => {});
        throw error;
      } finally {
        questions.delete(questionId);
        signal?.removeEventListener("abort", abort);
        report();
      }
    },
  });
  pi.registerTool({
    name: "shepard_complete",
    label: "Complete Shepard task",
    description:
      "Submit the immutable final text response. Only parent acceptance completes the task. Direct sessions stay open. " +
      "After a valid workflow result (including a FAIL verdict), Shepard requests graceful shutdown of its children " +
      "unless the installed workflow exports retainChildren = true. Failed or stopped workflows do not start cleanup.",
    parameters: Type.Object({ response: Type.String() }, { additionalProperties: false }),
    async execute(_id, input, signal) {
      signal?.throwIfAborted();
      const acknowledged = connection()
        .rpc.complete(input)
        .then((value) => {
          disarmReminders();
          return value;
        });
      const value = await waitFor(acknowledged, signal);
      return {
        ...protocolResult(value),
        terminate: true,
      };
    },
  });
}
