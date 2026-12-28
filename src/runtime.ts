import { randomUUID } from "node:crypto";
import type { Socket } from "node:net";
import timers from "node:timers/promises"; // Node MockTimers replaces the module property, not a named import.
import { Catalog, validate, type AgentDefinition, type WorkflowDefinition } from "./catalog.ts";
import {
  listen,
  socketRpc,
  waitFor,
  type Binding,
  type Channel,
  type ChildMethods,
  type ParentMethods,
} from "./bridge.ts";
import { nativeCommandTimeoutMs, type NativeAdapter } from "./herdr.ts";
import {
  terminal,
  jsonValue,
  isReference,
  parseRecord,
  type Progress,
  type Question,
  errorText,
  type TaskDetail,
  type Task,
  type TaskState,
  type TaskRecord,
  type ChildTask,
  type OwnedResource,
  type WorkflowTask,
  type Json,
  type RunOutcome,
  type TaskSummary,
  type WorkflowContext,
  parseSessionName,
  type SessionName,
} from "./types.ts";

type ChildBinding = { channel?: Channel<ChildMethods>; ready: boolean; exiting: boolean };
type ChildResource = {
  identity: Omit<Binding, "endpoint">;
  controller: AbortController;
  listener?: Awaited<ReturnType<typeof listen>>;
  binding?: ChildBinding;
  candidate?: Channel<ChildMethods>;
  launch?: { agent: AgentDefinition; directory: string; name: SessionName };
  prompt?: string;
  initialized: boolean;
  dispatched: boolean;
  launching?: Promise<void>;
  releasing?: Promise<void>;
  disposal?: Promise<void>;
};
type CleanupProbeResult = "retry" | "unconfirmed" | "shutdown" | "closed";
const maxCleanupCommands = 2;
const closeFailureDiagnostic = (error: unknown) => "Native close unconfirmed: " + errorText(error);
function closureNotice(resource?: OwnedResource): string {
  return resource?.open === false
    ? `Owned ${resource.kind} closed; process termination is not independently confirmed`
    : "closure and process termination are unconfirmed";
}
function throwFailures(results: PromiseSettledResult<unknown>[]): void {
  const errors = results.flatMap((result) => (result.status === "rejected" ? [result.reason] : []));
  if (errors.length) throw new AggregateError(errors, errors.map(errorText).join("; "), { cause: errors[0] });
}

/** Native append/notification hooks authorize existing-task references at their handoff boundary. */
export interface Host {
  sessionId: string;
  cwd: string;
  instructionDirectory: string;
  history(): unknown[];
  visible(id: string): boolean;
  record(entry: TaskRecord, initial?: boolean): boolean;
  notify(
    task: { taskId: string; status: Task["status"]; question?: Question; progress?: Progress },
    triggerTurn: boolean,
    event?: "outcome",
  ): void;
  diagnostic(error: string): void;
}
export const HISTORY_TYPE = "shepard.task.v1";
function stateOf(
  task: TaskState &
    Partial<Pick<Task, "activity" | "questions" | "progress">> & {
      children?: string[];
      connection?: ChildTask["connection"];
    },
): TaskState {
  const {
    children: _children,
    activity: _activity,
    questions: _questions,
    progress: _progress,
    connection: _connection,
    ...state
  } = task;
  return state;
}
function replay(history: unknown[], sessionId: string, taskId?: string): Map<string, Task> {
  const pending = new Map<
    string,
    {
      state: TaskState;
      questions: Map<string, Question>;
      progress: Progress[];
    }
  >();
  for (const value of history) {
    const entry = parseRecord(value);
    if (entry.parentSessionId !== sessionId || (taskId !== undefined && entry.taskId !== taskId)) continue;
    const previous = pending.get(entry.taskId);
    if (entry.kind === "child" || entry.kind === "workflow") {
      pending.set(entry.taskId, {
        state: stateOf(entry),
        // Older native snapshots can contain collections; new records append them separately.
        questions: entry.questions
          ? new Map(entry.questions.map((question) => [question.questionId, question]))
          : (previous?.questions ?? new Map()),
        progress: entry.progress ? [...entry.progress] : (previous?.progress ?? []),
      });
    } else {
      if (!previous) throw new Error("Native Shepard event has no task reference: " + entry.taskId);
      if (entry.kind === "progress") previous.progress.push(entry.progress);
      else previous.questions.set(entry.question.questionId, entry.question);
    }
  }
  return new Map(
    [...pending].map(([id, value]) => {
      const task = {
        ...value.state,
        activity: "unknown" as const,
        questions: [...value.questions.values()],
        progress: value.progress,
      };
      return [id, task.kind === "child" ? { ...task, connection: "unknown" } : task];
    }),
  );
}
/** A retained module context holds this detachable cell, not its settled execution owner. */
function workflowContext(signal: AbortSignal, run: WorkflowContext["run"]) {
  let invoke: WorkflowContext["run"] | undefined = run;
  return {
    value: {
      signal,
      run(key: string, input: Parameters<WorkflowContext["run"]>[1]) {
        if (invoke) return invoke(key, input);
        const rejected = Promise.reject<RunOutcome>(new Error("Workflow is finalizing or has already settled"));
        void rejected.catch(() => {});
        return rejected;
      },
    },
    detach() {
      invoke = undefined;
    },
  };
}
/** Own execution across navigation; Pi's current branch selects its references. */
export class Runtime {
  private readonly tasks: Map<string, Task>;
  private live = new Map<string, ChildResource>();
  private disposal?: Promise<void>;
  private readonly closing = new Map<string, { result: Promise<boolean>; explicit: boolean }>();
  private readonly cleanups = new Set<Promise<void>>();
  private readonly cleanupWaiters = new Set<() => void>();
  private cleanupCommands = 0;
  private coordinators = new Map<string, AbortController>();
  private listeners = new Set<() => void>();
  private lifetime = new AbortController();
  private limit?: number;
  private readonly host: Host;
  private readonly catalog: Catalog;
  private native: NativeAdapter;
  constructor(host: Host, catalog: Catalog, native: NativeAdapter, history: unknown[] = []) {
    this.host = host;
    this.catalog = catalog;
    this.native = native;
    this.tasks = replay(history, host.sessionId);
    for (const task of this.tasks.values()) {
      if (task.kind === "child") {
        this.save({ ...task, connection: "disconnected", activity: "unknown" }, []);
        this.cancelQuestions(task.taskId);
      } else if (!terminal(task))
        this.save({
          ...task,
          status: "stopped",
          cause: "coordinator_lost",
          activity: "unknown",
        });
    }
  }
  private lookup(id: string): Task | undefined {
    const owned = this.tasks.get(id);
    if (owned) return owned;
    const history = this.host.history();
    if (
      !history.some(
        (value) => isReference(value) && value.taskId === id && value.parentSessionId === this.host.sessionId,
      )
    )
      return undefined;
    return replay(history, this.host.sessionId, id).get(id);
  }
  private owned(id: string): Task {
    const task = this.lookup(id);
    if (!task || task.parentSessionId !== this.host.sessionId) throw new Error("Unknown owned Shepard task: " + id);
    return task;
  }
  private detail(id: string): TaskDetail {
    const task = this.owned(id);
    const children = new Set<string>();
    if (task.kind === "workflow") {
      const include = (child: Pick<TaskState, "taskId" | "parentSessionId" | "kind">) => {
        if (
          child.parentSessionId === this.host.sessionId &&
          child.kind === "child" &&
          "parentTaskId" in child &&
          child.parentTaskId === id
        )
          children.add(child.taskId);
      };
      if (!this.coordinators.has(id))
        for (const value of this.host.history()) if (isReference(value)) include(this.tasks.get(value.taskId) ?? value);
      for (const child of this.tasks.values()) include(child);
    }
    return { ...task, children: [...children] };
  }
  private requireVisible(id: string): void {
    if (!this.host.visible(id))
      throw new Error(
        (this.tasks.has(id) ? "Shepard task is absent from the current branch: " : "Unknown owned Shepard task: ") + id,
      );
  }
  private visibleDetail(id: string): TaskDetail {
    this.requireVisible(id);
    const task = this.detail(id);
    if (task.kind === "child") {
      const pending = task.pendingControl && `Pi has not acknowledged the pending ${task.pendingControl}`;
      const closure =
        task.resource &&
        (task.resource.open === false || (task.status === "stopped" && task.cause === "close")) &&
        closureNotice(task.resource);
      if (pending || closure) task.diagnostic = [pending, closure, task.diagnostic].filter(Boolean).join("; ");
    }
    return { ...task, children: task.children.filter((child) => this.host.visible(child)) };
  }
  get(id: string): TaskDetail {
    return structuredClone(this.visibleDetail(id));
  }
  private child(id: string): ChildTask {
    const task = this.owned(id);
    if (task.kind !== "child") throw new Error("Operation requires a child task: " + id);
    return task;
  }
  private save(
    task: Task,
    records: TaskRecord[] = [stateOf(task)],
    { required = false, initial = false }: { required?: boolean; initial?: boolean } = {},
  ): boolean | undefined {
    this.lifetime.signal.throwIfAborted();
    // Unconfirmed native control keeps later observations unknown, including questions.
    if (task.kind === "child" && task.pendingControl) task = { ...task, activity: "unknown" };
    const publish = () => {
      let recorded = true;
      for (const record of records) {
        if (this.host.record(structuredClone(record), initial)) continue;
        if (required || initial)
          throw new Error(
            "Shepard outcome could not be recorded: task is absent from the current branch: " + task.taskId,
          );
        recorded = false;
      }
      return recorded;
    };
    // Acceptance needs its record. Owned observations/control must survive unavailable publication.
    if (required || initial) publish();
    const { children: _children, ...current }: Task & { children?: string[] } = task;
    this.tasks.set(task.taskId, current);
    for (const listener of this.listeners) listener();
    if (!required && !initial) {
      try {
        return publish();
      } catch (error) {
        const resource = task.kind === "child" ? task.resource : undefined;
        this.host.diagnostic(
          "Shepard recording failed for task " +
            task.taskId +
            (resource ? ", " + resource.kind + " " + resource.id : "") +
            (task.kind === "child" ? ", session " + task.sessionId : "") +
            ": " +
            errorText(error),
        );
      }
    }
  }
  private update(id: string, change: (task: ChildTask) => ChildTask, record: boolean) {
    const task = change(this.child(id));
    return this.save(task, record ? [stateOf(task)] : []);
  }
  pendingQuestion(id: string, questionId: string): Question | undefined {
    return this.owned(id).questions.find((q) => q.questionId === questionId && q.state === "pending");
  }
  private announce(id: string, trigger: boolean, event?: "outcome"): void {
    try {
      if (!this.lifetime.signal.aborted) {
        const task = this.owned(id);
        this.host.notify(
          {
            taskId: id,
            status: task.status,
            question: task.questions.findLast((question) => question.state === "pending"),
            progress: task.progress.at(-1),
          },
          trigger,
          event,
        );
      }
    } catch (error) {
      this.host.diagnostic("Native Shepard notification failed: " + errorText(error));
    }
  }
  summaries(): TaskSummary[] {
    const history = this.host.history();
    const references = new Set(
      history.flatMap((value) =>
        isReference(value) && value.parentSessionId === this.host.sessionId ? [value.taskId] : [],
      ),
    );
    let recovered: Map<string, Task> | undefined;
    return [...references].map((id) => {
      const task = this.tasks.get(id) ?? (recovered ??= replay(history, this.host.sessionId)).get(id);
      if (!task) throw new Error("Unknown owned Shepard task: " + id);
      const state = task.status === "stopped" ? { status: task.status, cause: task.cause } : { status: task.status };
      const base = { taskId: id, parentSessionId: task.parentSessionId, activity: task.activity, ...state };
      return task.kind === "child"
        ? {
            ...base,
            kind: "child",
            connection: task.connection,
            ...(task.parentTaskId ? { parentTaskId: task.parentTaskId } : {}),
            ...(task.initialName === undefined ? {} : { initialName: task.initialName }),
          }
        : { ...base, kind: "workflow" };
    });
  }
  async start(
    agentName: string,
    prompt: string,
    name: unknown,
    parentTaskId?: string,
    signal = this.lifetime.signal,
  ): Promise<{ taskId: string; initialName: SessionName }> {
    const suppliedName = parentTaskId !== undefined && name === undefined ? undefined : parseSessionName(name);
    const [agent, limit] = await Promise.all([this.catalog.agent(agentName), this.catalog.limit()]);
    const initialName = suppliedName ?? parseSessionName(agent.name);
    signal.throwIfAborted();
    this.lifetime.signal.throwIfAborted();
    if (parentTaskId) this.requireVisible(parentTaskId);
    if (parentTaskId && terminal(this.owned(parentTaskId))) throw new Error("Workflow has already settled");
    this.limit = limit;
    const task: ChildTask & { readonly initialName: SessionName } = {
      taskId: randomUUID(),
      kind: "child",
      parentSessionId: this.host.sessionId,
      ...(parentTaskId ? { parentTaskId } : {}),
      status: "queued",
      activity: "unknown",
      connection: "unknown",
      questions: [],
      progress: [],
      agent: agent.name,
      model: agent.model,
      cwd: this.host.cwd,
      sessionId: randomUUID(),
      initialName,
    };
    this.save(task, [stateOf(task)], { initial: true });
    this.live.set(task.taskId, {
      identity: {
        taskId: task.taskId,
        parentSessionId: task.parentSessionId,
        sessionId: task.sessionId,
        agentName: task.agent,
        model: task.model,
      },
      controller: new AbortController(),
      initialized: false,
      dispatched: false,
      prompt,
      launch: { agent, directory: this.host.instructionDirectory, name: task.initialName },
    });
    this.pump();
    return { taskId: task.taskId, initialName: task.initialName };
  }
  private eligible(task: ChildTask): boolean {
    return (
      !this.lifetime.signal.aborted &&
      (!task.parentTaskId ||
        (!terminal(this.owned(task.parentTaskId)) && !this.coordinators.get(task.parentTaskId)?.signal.aborted)) &&
      this.host.visible(task.taskId)
    );
  }
  pump(): void {
    if (this.lifetime.signal.aborted) return;
    let count = [...this.tasks.values()].filter(
      (task) => task.kind === "child" && !terminal(task) && task.status !== "queued",
    ).length;
    for (const id of this.live.keys()) this.dispatch(id);
    for (const [id, child] of this.live) {
      if (this.limit === undefined || count >= this.limit) break;
      const task = this.child(id);
      if (task.status !== "queued" || child.controller.signal.aborted || !this.eligible(task)) continue;
      this.save({ ...task, status: "starting" });
      count++;
      child.launching = this.launch(id, child);
      void child.launching.then(() => this.dispatch(id)).catch((error) => this.fail(id, error));
    }
  }
  private dispatch(id: string): void {
    const child = this.live.get(id);
    const task = this.child(id);
    if (
      !child ||
      task.status !== "starting" ||
      !child.initialized ||
      !child.binding?.ready ||
      child.dispatched ||
      child.controller.signal.aborted ||
      child.prompt === undefined ||
      !this.eligible(task)
    )
      return;
    // No await between eligibility and the one native assignment handoff.
    const prompt = child.prompt;
    child.prompt = undefined;
    child.dispatched = true;
    void this.connection(id)
      .assign({ prompt })
      .then(() => {
        if (!this.lifetime.signal.aborted) {
          const current = this.child(id);
          if (!terminal(current)) this.save({ ...current, status: "running" });
        }
      })
      .catch((error) => this.fail(id, error));
  }
  private fail(id: string, error: unknown): void {
    if (this.lifetime.signal.aborted) return;
    const task = this.owned(id);
    if (!terminal(task)) this.finish({ ...task, status: "failed", error: errorText(error), activity: "unknown" });
    else if (task.kind === "workflow") this.host.diagnostic("Shepard workflow control failed: " + errorText(error));
  }
  private finish(task: Task, required = false): void {
    if (terminal(this.owned(task.taskId)))
      throw new Error("Task already has an immutable terminal outcome: " + task.taskId);
    this.save(task, [stateOf(task)], { required });
    const child = this.live.get(task.taskId);
    if (child && !child.dispatched) this.cancelInitialization(child);
    if (task.kind === "workflow" || !task.parentTaskId) this.announce(task.taskId, true, "outcome");
    this.pump();
  }
  private cancelInitialization(child: ChildResource): void {
    child.controller.abort();
    child.prompt = undefined;
    if (!child.launching) child.launch = undefined;
  }
  private retireBinding(child: ChildResource): void {
    const binding = child.binding;
    if (!binding?.channel) return;
    const channel = binding.channel;
    // Keep the identity (not the channel) so a later disconnect cannot erase a replacement.
    binding.channel = undefined;
    binding.ready = false;
    const task: ChildTask = { ...this.child(child.identity.taskId), connection: "disconnected", activity: "unknown" };
    // Retirement still changes transient facts; a retired parent cannot publish or cancel persisted questions.
    if (this.lifetime.signal.aborted) this.tasks.set(task.taskId, task);
    else {
      this.save(task, []);
      this.cancelQuestions(task.taskId, channel.rpc);
    }
    channel.dispose();
  }
  private accept(id: string, child: ChildResource, socket: Socket): void {
    if (child.disposal || child.releasing) {
      socket.destroy();
      return;
    }
    // Unidentified traffic may replace another candidate, never the validated binding.
    child.candidate?.dispose();
    const binding: ChildBinding = { ready: false, exiting: false };
    const recordChildFailure = (error: string) => {
      const task = this.child(id);
      if (!terminal(task)) this.finish({ ...task, status: "failed", error, activity: "unknown" });
      else this.save({ ...task, activity: "unknown" }, []);
    };
    const methods: ParentMethods = {
      hello: (input) => {
        if (child.candidate !== channel || child.disposal) throw new Error("Shepard launch identity is not bound");
        if (
          input.taskId !== id ||
          input.parentSessionId !== child.identity.parentSessionId ||
          input.sessionId !== child.identity.sessionId
        )
          throw new Error("Shepard launch identity mismatch");
        this.retireBinding(child);
        child.binding = binding;
        child.candidate = undefined;
        this.update(id, (current) => ({ ...current, connection: "connected", activity: "unknown" }), false);
        return { bound: true };
      },
      initializing: () => {
        binding.ready = false;
        this.update(id, (task) => ({ ...task, activity: "unknown" }), false);
        return {};
      },
      ready: (input) => {
        const task = this.child(id);
        if (input.model !== child.identity.model || input.cwd !== task.cwd)
          throw new Error("Native execution identity differs from configured launch");
        binding.ready = true;
        this.update(
          id,
          (current) => ({
            ...current,
            sessionFile: input.sessionFile,
            connection: "connected",
            activity: "unknown",
          }),
          task.sessionFile !== input.sessionFile,
        );
        this.pump();
        return { ready: true };
      },
      startupError: ({ error }) => {
        const cause = new Error(error);
        binding.ready = false;
        const task = this.child(id);
        if (!terminal(task)) this.fail(id, cause);
        else this.save({ ...task, activity: "unknown", diagnostic: "Shepard initialization failed: " + error });
        return {};
      },
      activity: ({ activity }) => {
        this.update(id, (task) => ({ ...task, activity }), false);
        return {};
      },
      progress: ({ message }) => {
        const task = this.child(id),
          postTask = terminal(task);
        const progress = { taskId: id, message, postTask };
        this.save({ ...task, progress: [...task.progress, progress] }, [
          { kind: "progress", taskId: id, parentSessionId: task.parentSessionId, progress },
        ]);
        this.announce(id, false);
        return { taskId: id, postTask };
      },
      ask: ({ questionId, question: text }) => {
        const task = this.child(id),
          postTask = terminal(task);
        if (task.pendingControl) throw new Error("Question cancelled during pending native control");
        if (task.questions.some((q) => q.questionId === questionId)) throw new Error("Duplicate question ID");
        const question = {
          taskId: id,
          questionId,
          question: text,
          postTask,
          state: "pending" as const,
        };
        this.save(
          {
            ...task,
            questions: [...task.questions, question],
            activity: "waiting_for_parent",
          },
          [{ kind: "question", taskId: id, parentSessionId: task.parentSessionId, question }],
        );
        this.announce(id, true);
        return { taskId: id, questionId, postTask };
      },
      cancelQuestion: ({ questionId }) => {
        const task = this.child(id);
        const pending = task.questions.find((q) => q.questionId === questionId && q.state === "pending");
        if (pending) {
          const question: Question = { ...pending, state: "cancelled" };
          this.save({ ...task, questions: task.questions.map((q) => (q.questionId === questionId ? question : q)) }, [
            { kind: "question", taskId: id, parentSessionId: task.parentSessionId, question },
          ]);
        }
        return {};
      },
      complete: ({ response }) => {
        const task = this.child(id);
        this.finish({ ...task, status: "completed", response }, true);
        return { taskId: id, status: "completed" };
      },
      interrupted: () => {
        this.cancelQuestions(id);
        const task = this.child(id);
        const { pendingControl, diagnostic: _diagnostic, ...clean } = task;
        const observed = {
          ...clean,
          activity: "idle" as const,
        };
        if (!terminal(task))
          this.finish({
            ...observed,
            status: "stopped",
            cause: pendingControl ?? "interrupt",
          });
        else if (pendingControl) this.save(observed);
        return {};
      },
      exiting: () => {
        binding.exiting = true;
        // Reply before Pi exits. Native confirmation is a separate parent operation.
        recordChildFailure("Child session ended: quit");
        return {};
      },
      failure: ({ error }) => {
        recordChildFailure(error);
        return {};
      },
    };
    const channel = socketRpc<ChildMethods>(socket, methods, (name) => {
      if (name !== "hello" && (child.binding?.channel !== channel || child.disposal))
        throw new Error("Shepard launch identity is not bound");
    });
    binding.channel = channel;
    child.candidate = channel;
    void channel.closed.then(() => {
      if (child.candidate === channel) child.candidate = undefined;
      if (child.binding?.channel !== channel) return;
      this.disconnected(child);
    });
  }
  private disconnected(child: ChildResource, error?: Error): void {
    if (this.lifetime.signal.aborted) return;
    this.retireBinding(child);
    if (!child.initialized)
      child.controller.abort(error ?? new Error("Child endpoint disconnected during initialization"));
    const diagnostic = error ? "Shepard endpoint server error: " + errorText(error) : undefined;
    this.update(
      child.identity.taskId,
      (task) => ({
        ...task,
        connection: "disconnected",
        activity: "unknown",
        ...(diagnostic ? { diagnostic } : {}),
      }),
      error !== undefined,
    );
  }
  private async openNative(id: string, child: ChildResource, endpoint: string): Promise<void> {
    const launch = child.launch;
    child.launch = undefined;
    if (!launch) return;
    await this.native.open(
      {
        binding: { ...child.identity, endpoint },
        agent: launch.agent,
        directory: launch.directory,
        name: launch.name,
        diagnostic: (message) => this.host.diagnostic(message),
        cwd: this.child(id).cwd,
        signal: AbortSignal.any([child.controller.signal, this.lifetime.signal]),
      },
      (resource) => {
        const reference = resource.kind + " " + resource.id;
        if (this.lifetime.signal.aborted) {
          this.host.diagnostic(
            "Shepard retired task " +
              id +
              " retains " +
              reference +
              ", session " +
              child.identity.sessionId +
              "; " +
              closureNotice(resource),
          );
          // The adapter can still interpret the native reply, but must not publish through this owner.
          return;
        }
        // Claim before publishing so an absent branch reference or failed append cannot orphan the resource.
        const recorded = this.update(
          id,
          (task) => ({
            ...task,
            resource,
            ...(terminal(task) && {
              diagnostic:
                "Owned " +
                resource.kind +
                " acquired after assignment settled" +
                (resource.open && !(task.status === "stopped" && task.cause === "close")
                  ? "; " + closureNotice(resource)
                  : ""),
            }),
          }),
          true,
        );
        if (recorded === false)
          this.host.diagnostic(
            "Shepard hidden task " +
              id +
              " retains " +
              reference +
              ", session " +
              child.identity.sessionId +
              "; no facts appended to the selected branch",
          );
      },
    );
  }
  private async launch(id: string, child: ChildResource): Promise<void> {
    const signal = child.controller.signal;
    try {
      signal.throwIfAborted();
      this.native.checkParent();
      child.listener = await listen(
        (socket) => this.accept(id, child, socket),
        (error) => {
          child.candidate?.dispose();
          child.candidate = undefined;
          this.disconnected(child, error);
          void child.launching
            ?.catch(() => {})
            .then(() => this.release(child))
            .catch(() => {});
        },
      );
      signal.throwIfAborted();
      // Let the adapter report the native result before handling assignment cancellation.
      await this.openNative(id, child, child.listener.path);
      signal.throwIfAborted();
      // Native launch has its own bounds. This wait covers readiness only.
      const deadline = AbortSignal.timeout(30_000);
      const readiness = AbortSignal.any([signal, deadline]);
      try {
        do {
          await this.observe(() => (child.binding?.ready ? true : undefined), readiness, {
            cancelled: "Shepard wait cancelled",
          });
        } while (!child.binding?.ready);
      } catch (error) {
        // observe discards abort reasons; any() retains the winner so only readiness expiry gets this diagnostic.
        if (readiness.aborted && readiness.reason === deadline.reason)
          throw new Error(
            `Child initialization timed out; inspect known ${this.child(id).resource?.kind ?? "resource"}/session and permission integration`,
            {
              cause: deadline.reason,
            },
          );
        signal.throwIfAborted();
        throw error;
      }
      signal.throwIfAborted();
      child.initialized = true;
    } catch (error) {
      const cancelled =
        (signal.aborted && error === signal.reason) ||
        (this.lifetime.signal.aborted && error === this.lifetime.signal.reason);
      const task = this.child(id);
      if (!cancelled && (this.lifetime.signal.aborted || terminal(task)))
        this.host.diagnostic(
          "Shepard native startup failed for task " +
            id +
            (task.resource ? ", " + task.resource.kind + " " + task.resource.id : "") +
            ", session " +
            child.identity.sessionId +
            ": " +
            errorText(error),
        );
      throw error;
    } finally {
      child.launch = undefined;
      if (!this.child(id).resource?.open) await this.release(child).catch(() => {});
    }
  }
  private async release(child: ChildResource): Promise<void> {
    if (child.binding?.channel) this.disconnected(child);
    child.candidate?.dispose();
    child.candidate = undefined;
    const listener = child.listener;
    if (!listener) return;
    child.releasing ??= listener.dispose().catch((error) => {
      this.host.diagnostic(
        "Shepard endpoint cleanup failed for task " + child.identity.taskId + ": " + errorText(error),
      );
      throw error;
    });
    await child.releasing;
    if (child.listener === listener) child.listener = undefined;
  }
  private disposeChild(child: ChildResource): Promise<void> {
    return (child.disposal ??= (async () => {
      this.cancelInitialization(child);
      this.retireBinding(child);
      child.candidate?.dispose();
      await child.launching?.catch(() => {});
      await this.release(child);
      this.live.delete(child.identity.taskId);
    })());
  }
  /** Native binding access is also an intentional adapter-test seam, not publication authorization. */
  connection(id: string) {
    const child = this.live.get(id);
    const channel = child?.binding?.channel;
    if (!channel || child.disposal) throw new Error("No usable child connection; live state is uncertain: " + id);
    return channel.rpc;
  }
  async send(id: string, message: string): Promise<unknown> {
    this.requireVisible(id);
    if (this.child(id).resource?.open === false) throw new Error("Owned child resource is closed: " + id);
    await this.connection(id).guidance({ message });
    this.requireVisible(id);
    return { taskId: id, submitted: true };
  }
  async reply(id: string, questionId: string, message: string): Promise<unknown> {
    this.requireVisible(id);
    const task = this.child(id);
    if (!task.questions.some((q) => q.questionId === questionId && q.state === "pending"))
      throw new Error("Stale or unrelated question: " + questionId);
    await this.connection(id).reply({ questionId, message });
    const current = this.child(id);
    const pending = current.questions.find((q) => q.questionId === questionId && q.state === "pending");
    if (!pending) throw new Error("Question was cancelled before reply confirmation");
    const question: Question = { ...pending, state: "replied", reply: message };
    this.save({ ...current, questions: current.questions.map((q) => (q.questionId === questionId ? question : q)) }, [
      { kind: "question", taskId: id, parentSessionId: current.parentSessionId, question },
    ]);
    this.requireVisible(id);
    return { taskId: id, questionId, replied: true };
  }
  private cancelQuestions(id: string, peer = this.live.get(id)?.binding?.channel?.rpc): void {
    const task = this.child(id);
    const cancelled: Question[] = [];
    const questions = task.questions.map((question) => {
      if (question.state !== "pending") return question;
      const changed: Question = { ...question, state: "cancelled" };
      cancelled.push(changed);
      return changed;
    });
    if (!cancelled.length) return;
    this.save(
      { ...task, questions },
      cancelled.map((question) => ({
        kind: "question",
        taskId: id,
        parentSessionId: task.parentSessionId,
        question,
      })),
    );
    for (const question of cancelled) {
      try {
        void peer?.cancelQuestion({ questionId: question.questionId }).catch(() => {});
      } catch {
        /* Owned cancellation is best effort, independently of visibility or native abort confirmation. */
      }
    }
  }
  async control(id: string, cause: "interrupt" | "stop" | "close"): Promise<TaskDetail> {
    this.requireVisible(id);
    if (cause === "close") return this.close(id);
    await this.controlOwned(id, cause);
    // Control ownership is not publication authority for the resulting detail.
    return this.get(id);
  }
  private async stopWorkflow(
    task: TaskDetail & { kind: "workflow" },
    outcome: { status: "failed"; error: string } | { status: "stopped"; cause: "stop" },
  ): Promise<void> {
    this.coordinators.get(task.taskId)?.abort();
    // Settle synchronously before child control, but a failed publication cannot skip those operations.
    const settle = async () => {
      if (!terminal(task)) this.finish({ ...task, ...outcome, activity: "unknown" });
    };
    // An immutable outcome does not end descendants or their current questions.
    throwFailures(
      await Promise.allSettled([settle(), ...task.children.map((child) => this.controlOwned(child, "stop"))]),
    );
  }
  private async close(id: string): Promise<TaskDetail> {
    this.lifetime.signal.throwIfAborted();
    const selected = this.owned(id);
    if (selected.kind !== "child") throw new Error("Workflow supports stop, not close");
    const { resource } = selected;
    if (!resource && selected.status !== "queued" && selected.status !== "starting")
      throw new Error("No owned native resource is known for " + id);

    const child = this.live.get(id);
    this.cancelQuestions(id);
    if (child) this.cancelInitialization(child);
    const task = this.child(id);
    if (!terminal(task))
      this.finish({
        ...task,
        status: "stopped",
        cause: "close",
        activity: "unknown",
        ...(!resource &&
          task.status === "starting" && {
            diagnostic: "Assignment relinquished without a known resource; " + closureNotice(),
          }),
      });

    // Retain a history-only child so navigation cannot discard a handed-off close result.
    if (resource?.open && !this.tasks.has(id)) this.tasks.set(id, task);
    // Join acquisition and IPC teardown even when no resource was known at request time.
    const results = await Promise.allSettled([
      resource?.open ? this.closeNative(id, resource, true) : undefined,
      child ? this.disposeChild(child) : undefined,
    ]);
    const [native, cleanup] = results;
    if (this.lifetime.signal.aborted || cleanup.status === "rejected") throwFailures(results);
    if (native.status === "rejected") {
      // Report this attempt's error even if another attempt has since closed the resource.
      try {
        this.requireVisible(id);
      } catch (error) {
        throwFailures([...results, { status: "rejected", reason: error }]);
      }
      throwFailures(results);
    }
    const detail = this.get(id);
    if (this.lifetime.signal.aborted) throw new Error("Shepard runtime retired during close");
    return detail;
  }
  private closeNative(id: string, resource: OwnedResource, explicit = false): Promise<boolean> {
    const key = JSON.stringify([id, resource.kind, resource.id]);
    const pending = this.closing.get(key);
    if (pending) {
      pending.explicit ||= explicit;
      return pending.result;
    }
    const { promise: result, resolve } = Promise.withResolvers<boolean>();
    const close = { result, explicit };
    this.closing.set(key, close);
    resolve(
      (async () => {
        try {
          await this.native.close(resource, id);
        } catch (error) {
          // Explicit callers still get their own error if another operation has already confirmed closure.
          if (close.explicit && !this.lifetime.signal.aborted && this.matchingResource(id, resource)?.open)
            this.update(id, (task) => ({ ...task, diagnostic: closeFailureDiagnostic(error) }), true);
          throw error;
        }
        return this.recordClosure(id, resource);
      })().finally(() => this.closing.delete(key)),
    );
    return result;
  }
  private matchingResource(id: string, resource: OwnedResource): OwnedResource | undefined {
    const current = this.child(id).resource;
    return current?.kind === resource.kind && current.id === resource.id ? current : undefined;
  }
  private recordClosure(id: string, resource: OwnedResource): boolean {
    const current = this.matchingResource(id, resource);
    if (!current) throw new Error("Owned resource changed before closure could be recorded");
    if (!current.open) return true;
    if (this.lifetime.signal.aborted) return false;
    this.update(
      id,
      ({ diagnostic: _diagnostic, ...task }) => ({ ...task, resource: { ...resource, open: false } }),
      true,
    );
    return true;
  }
  private async withCleanupSlot(
    signal: AbortSignal,
    run: () => Promise<CleanupProbeResult>,
  ): Promise<CleanupProbeResult> {
    signal.throwIfAborted();
    if (this.cleanupCommands < maxCleanupCommands) this.cleanupCommands++;
    else {
      const { promise, resolve, reject } = Promise.withResolvers<void>();
      const abort = () => {
        if (this.cleanupWaiters.delete(resolve)) reject(signal.reason);
      };
      this.cleanupWaiters.add(resolve);
      signal.addEventListener("abort", abort, { once: true });
      try {
        await promise;
      } finally {
        signal.removeEventListener("abort", abort);
      }
    }
    try {
      return await run();
    } finally {
      const next = this.cleanupWaiters.values().next().value;
      // Transfer the occupied slot to one waiter, or return it to the pool.
      if (next) {
        this.cleanupWaiters.delete(next);
        next();
      } else this.cleanupCommands--;
    }
  }
  private async cleanupChild(child: ChildResource, resource: OwnedResource): Promise<void> {
    const id = child.identity.taskId;
    const { binding } = child;
    const cancelled = AbortSignal.any([child.controller.signal, this.lifetime.signal]);
    const deadline = performance.now() + nativeCommandTimeoutMs;
    const timeLeft = () => deadline - performance.now();
    const expiry = AbortSignal.timeout(Math.max(0, Math.ceil(timeLeft())));
    const signal = AbortSignal.any([cancelled, expiry]);
    const timeout = new Error("Graceful shutdown observation timed out");
    const remaining = () => {
      cancelled.throwIfAborted();
      if (!this.matchingResource(id, resource)?.open) throw new Error("Owned resource changed before graceful closure");
      if (!binding || child.binding !== binding || (!binding.exiting && !binding.channel))
        throw new Error("Current child binding unavailable, lost or replaced before graceful closure");
      const ms = timeLeft();
      if (ms <= 0 || expiry.aborted) throw timeout;
      return ms;
    };
    const target = `task ${id}, ${resource.kind} ${resource.id}`;
    const report = (error: unknown) =>
      this.host.diagnostic(`Shepard graceful cleanup failed for ${target}: ${errorText(error)}`);
    const reportWaitFailure = (error: unknown) => {
      if (!cancelled.aborted) report(expiry.aborted ? timeout : error);
    };
    let outcome: CleanupProbeResult = "retry";
    try {
      remaining();
      // The workflow may record its result after this binding has already reported quit.
      if (binding?.channel && !binding.exiting) {
        await waitFor(binding.channel.rpc.shutdown({}), signal);
        await this.observe(
          () => {
            remaining();
            return binding.exiting || undefined;
          },
          signal,
          { cancelled: "Graceful shutdown indication not received" },
        );
      }
      for (let interval = 100; ; interval = Math.min(interval * 2, 2000)) {
        outcome = await this.withCleanupSlot(signal, async () => {
          const ms = Math.floor(remaining());
          if (ms < 1) throw timeout; // Zero would disable the native command timeout.
          try {
            if (!(await this.native.probeShutdown(resource, id, ms))) return "retry";
          } catch (error) {
            report(error);
            return "unconfirmed";
          }
          // A TUI probe establishes shutdown, not closure. A core probe has already verified closure.
          if (resource.kind === "pane") {
            try {
              remaining();
            } catch (error) {
              reportWaitFailure(error);
              return "shutdown";
            }
          }
          try {
            // Keep the confirming probe's slot through pane close so evidence cannot go stale waiting for capacity.
            const lateObservation = resource.kind === "terminal" && (expiry.aborted || timeLeft() <= 0);
            const updated =
              resource.kind === "pane" ? await this.closeNative(id, resource) : this.recordClosure(id, resource);
            if (lateObservation || !updated)
              this.host.diagnostic(
                `Shepard native closure confirmed for ${target}` +
                  (lateObservation ? " after graceful shutdown observation timed out" : "") +
                  (!updated ? ", but the record is stale because the parent retired" : ""),
              );
          } catch (error) {
            report(error);
            return "shutdown";
          }
          return "closed";
        });
        if (outcome !== "retry") break;
        await timers.setTimeout(Math.min(interval, remaining()), undefined, { signal });
      }
    } catch (error) {
      reportWaitFailure(error);
    } finally {
      // Confirmed closure ends the endpoint's lifetime. Shutdown evidence alone applies only to the old binding.
      if (
        outcome === "closed" ||
        (outcome === "shutdown" && child.binding === binding && this.matchingResource(id, resource))
      )
        await this.disposeChild(child).catch(() => {});
    }
  }
  private async controlOwned(id: string, cause: "interrupt" | "stop"): Promise<void> {
    this.lifetime.signal.throwIfAborted();
    const selected = this.detail(id);
    if (selected.kind === "workflow") {
      if (cause !== "stop") throw new Error("Workflow supports stop, not " + cause);
      await this.stopWorkflow(selected, { status: "stopped", cause: "stop" });
      return;
    }
    const child = this.live.get(id);
    this.cancelQuestions(id);
    const task = this.child(id);
    if (cause === "stop" && terminal(task)) return;
    if (task.status === "queued" || (task.status === "starting" && child && !child.dispatched)) {
      if (child) this.cancelInitialization(child);
      this.finish({ ...task, status: "stopped", cause, activity: "unknown" });
      return;
    }
    const { diagnostic: _diagnostic, ...fresh } = task;
    this.save({ ...fresh, pendingControl: cause, activity: "unknown" });
    try {
      await this.connection(id).abort({});
      // The API return does not confirm cancellation.
    } catch (error) {
      if (!this.lifetime.signal.aborted) {
        const current = this.child(id);
        if (current.pendingControl)
          this.save({
            ...current,
            diagnostic: "Native abort request failed: " + errorText(error),
            activity: "unknown",
          });
      }
    }
  }
  private observe<T>(
    predicate: () => T | undefined,
    signal: AbortSignal | undefined,
    options: { cancelled: string; timeout?: { ms: number; value: T } },
  ): Promise<T> {
    const cancellation = AbortSignal.any(signal ? [signal, this.lifetime.signal] : [this.lifetime.signal]);
    return new Promise((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const cleanup = () => {
        clearTimeout(timer);
        this.listeners.delete(check);
        cancellation.removeEventListener("abort", abort);
      };
      const done = (value: T) => {
        cleanup();
        resolve(value);
      };
      const abort = () => {
        cleanup();
        reject(new Error(options.cancelled));
      };
      const check = () => {
        try {
          const value = predicate();
          if (value !== undefined) done(value);
        } catch (error) {
          cleanup();
          reject(error);
        }
      };
      if (cancellation.aborted) {
        abort();
        return;
      }
      this.listeners.add(check);
      cancellation.addEventListener("abort", abort, { once: true });
      if (options.timeout) {
        const { ms, value } = options.timeout;
        timer = setTimeout(() => done(value), ms);
      }
      check();
    });
  }
  async wait(
    ids: string[],
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<{
    reason: "terminal" | "question" | "timeout";
    tasks: TaskDetail[];
  }> {
    const selected = () =>
      ids.flatMap((id) => {
        const task = this.visibleDetail(id);
        return [task, ...task.children.map((child) => this.visibleDetail(child))];
      });
    const reason = await this.observe<"terminal" | "question" | "timeout">(
      () => {
        if (selected().some((task) => task.questions.some((q) => q.state === "pending"))) return "question";
        if (ids.some((id) => terminal(this.owned(id)))) return "terminal";
        return undefined;
      },
      signal,
      {
        cancelled: "Shepard wait cancelled; tasks remain running",
        timeout: { ms: timeoutMs, value: "timeout" },
      },
    );
    return { reason, tasks: structuredClone(selected()) };
  }
  private async outcome(id: string): Promise<RunOutcome> {
    if (!terminal(this.owned(id)))
      await this.observe(() => (terminal(this.owned(id)) ? true : undefined), undefined, {
        cancelled: "Shepard coordinator disposed; inspect native history",
      });
    const task = this.child(id);
    switch (task.status) {
      case "completed":
        return { taskId: id, status: task.status, response: task.response };
      case "failed":
        return { taskId: id, status: task.status, error: task.error };
      case "stopped":
        return { taskId: id, status: task.status, cause: task.cause };
      default:
        throw new Error("Child has no terminal outcome");
    }
  }
  async workflow(name: string, args: Json): Promise<string> {
    const definition = await this.catalog.workflow(name);
    validate(definition.input, args, "workflow arguments");
    this.lifetime.signal.throwIfAborted();
    const taskId = randomUUID();
    const task: WorkflowTask = {
      taskId,
      kind: "workflow",
      name,
      parentSessionId: this.host.sessionId,
      status: "running",
      activity: "working",
      questions: [],
      progress: [],
    };
    this.save(task, [stateOf(task)], { initial: true });
    const controller = new AbortController();
    this.coordinators.set(taskId, controller);
    void this.executeWorkflow(taskId, definition, args, controller).catch((error) => this.fail(taskId, error));
    return taskId;
  }
  private async executeWorkflow(
    id: string,
    definition: WorkflowDefinition,
    args: Json,
    controller: AbortController,
  ): Promise<void> {
    const keys = new Set<string>();
    const admissions: Promise<unknown>[] = [];
    const context = workflowContext(controller.signal, (key, input) => {
      if (typeof key !== "string" || !key || keys.has(key))
        throw new Error("Workflow step keys must be nonempty and unique: " + key);
      keys.add(key);
      // After reservation, input and launch errors must reject the tracked promise, not throw from ctx.run.
      const admission = (async () => {
        const invalidInput = "ctx.run accepts only agent, prompt and name";
        const agent = input?.agent;
        if (typeof agent !== "string") throw new Error(invalidInput);
        const prompt = input.prompt;
        if (
          typeof prompt !== "string" ||
          Object.keys(input).some((k) => k !== "agent" && k !== "prompt" && k !== "name")
        )
          throw new Error(invalidInput);
        return this.start(agent, prompt, input.name, id, controller.signal);
      })();
      admissions.push(admission);
      const promise = admission.then(({ taskId }) => this.outcome(taskId));
      void promise.catch(() => {});
      return promise;
    });
    controller.signal.addEventListener("abort", context.detach, { once: true });
    try {
      const result = await waitFor(Promise.resolve(definition.execute(context.value, args)), controller.signal);
      controller.signal.throwIfAborted();
      jsonValue(result);
      validate(definition.output, result, "workflow result");
      let observed: number;
      do {
        observed = admissions.length;
        // Admission rejection belongs to workflow code; every actual child still needs its outcome.
        await Promise.allSettled(admissions);
        await Promise.all(this.detail(id).children.map((child) => this.outcome(child)));
      } while (admissions.length !== observed);
      // Getters invoked during final capture may not admit more steps after the drain.
      context.detach();
      controller.signal.throwIfAborted();
      // Validate the actual captured value after outstanding steps have settled.
      jsonValue(result);
      const accepted = structuredClone(result);
      jsonValue(accepted);
      validate(definition.output, accepted, "workflow result");
      const task = this.detail(id);
      if (task.kind !== "workflow") throw new Error("Invalid workflow identity");
      if (terminal(task)) return;
      this.finish(
        {
          ...task,
          status: "completed",
          result: accepted,
          activity: "idle",
        },
        true,
      );
      if (!definition.retainChildren) {
        for (const childId of task.children) {
          const child = this.live.get(childId);
          const resource = this.child(childId).resource;
          if (!child?.dispatched || !resource?.open || child.disposal || this.lifetime.signal.aborted) continue;
          const cleanup = this.cleanupChild(child, resource).finally(() => this.cleanups.delete(cleanup));
          this.cleanups.add(cleanup);
        }
      }
    } catch (error) {
      const task = this.detail(id);
      if (task.kind !== "workflow") throw new Error("Invalid workflow identity");
      if (!terminal(task)) await this.stopWorkflow(task, { status: "failed", error: errorText(error) });
    } finally {
      context.detach();
      controller.signal.removeEventListener("abort", context.detach);
      this.coordinators.delete(id);
    }
  }
  dispose(): Promise<void> {
    return (this.disposal ??= (async () => {
      this.lifetime.abort();
      for (const coordinator of this.coordinators.values()) coordinator.abort();
      const results = await Promise.allSettled([
        ...[...this.live.values()].map((child) => this.disposeChild(child)),
        ...[...this.closing.values()].map(({ result }) => result),
        ...this.cleanups,
      ]);
      throwFailures(results);
    })());
  }
}
