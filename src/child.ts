import * as fs from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { Type } from "typebox";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
  complete,
  idsSchema,
  letters,
  mailbox,
  optionalJSON,
  post,
  privateDir,
  readAssignment,
  stringSchema,
  validId,
  validate,
  validateMessage,
  validateSchema,
  writeJSON,
  type Assignment,
  type ChildState,
  type Message,
  type Schema,
} from "./core.ts";

export const PROTOCOL_TOOLS = ["shepard_contact", "shepard_complete"];

// Narrow consumer view of the configured permission package's public service.ts API.
export interface DelegationService {
  connectDelegation(
    identity: { parentSessionId: string; childSessionId: string; agentName: string; childCwd: string },
    options: { signal: AbortSignal },
  ): Promise<{ capability: string; delegationId: string; parentSessionId: string; childSessionId: string }>;
  getDelegationState(): { status: string; delegationId?: string };
  subscribeDelegatedWaits(
    listener: (pending: readonly { delegationId: string; childSessionId: string; requestId: string }[]) => void,
  ): () => void;
}
const questionAnswer = {
  type: "object",
  additionalProperties: false,
  required: ["text"],
  properties: { text: stringSchema },
};

export default function child(pi: ExtensionAPI, dir: string): void {
  let ready = false;
  let failure = "Child has not completed its permission/tool handshake";
  let assignment: Assignment;
  let allowed = new Set<string>();
  let service: DelegationService | undefined;
  let connection: AbortController | undefined;
  let unsubscribeWaits: (() => void) | undefined;
  let permissionWaiting = false;
  let questionWaits = 0;
  let startupDeadline = 0;
  let provider: Promise<{ getPermissionsService(id: string): DelegationService | undefined }>;
  pi.registerFlag("shepard-permission-service", {
    type: "string",
    description: "Permission package public service entrypoint",
  });
  let context: ExtensionContext | undefined;
  let state: ChildState = { activity: "blocked", at: Date.now() };
  let timer: ReturnType<typeof setInterval> | undefined;
  let started = false;
  const seen = new Set<string>();
  const lifetime = new AbortController();
  const saveState = () =>
    writeJSON(join(dir, "child.json"), { ...state, at: Date.now(), session: context?.sessionManager.getSessionFile() });
  const activity = (value: ChildState["activity"]) => {
    if ((permissionWaiting || questionWaits > 0) && value !== "error" && value !== "closed") value = "blocked";
    const changed = state.activity !== value;
    state = { activity: value, at: Date.now() };
    saveState();
    if (changed && (value === "idle" || value === "closed")) reportIncomplete(`Child is ${value}`);
  };
  function reportIncomplete(reason: string): void {
    if (started && !fs.existsSync(join(dir, "result.json")))
      post(dir, "to-parent", {
        kind: "progress",
        text: `Attention: ${reason.slice(0, 4000)}; task incomplete. Inspect the child and report the issue or provide guidance. Do not keep polling or automatically relaunch.`,
      });
  }

  async function answer<T>(box: string, id: string, schema: Schema, signal?: AbortSignal): Promise<T> {
    const combined = AbortSignal.any([lifetime.signal, ...(signal ? [signal] : [])]);
    const deadline = Date.now() + 10 * 60 * 1000;
    const file = join(mailbox(dir, box), `${validId(id)}.json`);
    while (Date.now() < deadline) {
      combined.throwIfAborted();
      const value = optionalJSON(file);
      if (value !== undefined) {
        validate(schema, value);
        return value as T;
      }
      await delay(100, undefined, { signal: combined });
    }
    throw new Error("No reply received within ten minutes");
  }

  pi.on("input", () => (ready ? undefined : { action: "handled" }));
  pi.on("session_before_switch", () => ({ cancel: true }));
  pi.on("session_before_fork", () => ({ cancel: true }));
  pi.on("before_agent_start", (event) => ({
    systemPrompt: `${event.systemPrompt}\n\n${ready ? assignment.agent.instructions : failure}\n\nUse shepard_contact for parent questions/progress. Permission decisions belong only to the human permission UI, never the parent agent. Finish the assigned task by calling shepard_complete, not by simply becoming idle.`,
  }));

  function permissionWait(active: boolean): void {
    if (permissionWaiting === active) return;
    permissionWaiting = active;
    pi.events.emit("herdr:blocked", { active, label: "Waiting for parent permission decision" });
    if (ready) activity(context?.isIdle() ? "idle" : "working");
  }

  async function connectPermissions(): Promise<void> {
    if (!context || !provider || lifetime.signal.aborted) return;
    let attempt: AbortController | undefined;
    try {
      const api = await provider;
      if (lifetime.signal.aborted) return;
      const childSessionId = context.sessionManager.getSessionId();
      const next = api.getPermissionsService(childSessionId);
      if (!next || next === service) return;
      ready = false;
      pi.setActiveTools([]);
      connection?.abort();
      unsubscribeWaits?.();
      unsubscribeWaits = undefined;
      permissionWait(false);
      service = next;
      if (
        typeof next.connectDelegation !== "function" ||
        typeof next.subscribeDelegatedWaits !== "function" ||
        typeof next.getDelegationState !== "function"
      )
        throw new Error("Permission package does not support interactive delegation");
      attempt = connection = new AbortController();
      const result = await next.connectDelegation(
        {
          parentSessionId: assignment.parentSession,
          childSessionId,
          agentName: assignment.agentName,
          childCwd: context.cwd,
        },
        { signal: AbortSignal.any([lifetime.signal, attempt.signal]) },
      );
      if (lifetime.signal.aborted || attempt.signal.aborted || api.getPermissionsService(childSessionId) !== next)
        return;
      if (
        result.capability !== "interactive-delegation-v1" ||
        !result.delegationId ||
        result.parentSessionId !== assignment.parentSession ||
        result.childSessionId !== childSessionId ||
        next.getDelegationState().status !== "ready" ||
        next.getDelegationState().delegationId !== result.delegationId
      )
        throw new Error("Permission delegation readiness mismatch");
      const available = new Set(pi.getAllTools().map((tool) => tool.name));
      for (const name of allowed) if (!available.has(name)) throw new Error(`Configured tool is unavailable: ${name}`);
      pi.setActiveTools([...allowed]);
      const active = pi.getActiveTools();
      if (active.length !== allowed.size || active.some((name) => !allowed.has(name)))
        throw new Error("Pi did not apply the exact tool allowlist");
      ready = true;
      activity(started ? "idle" : "ready");
      unsubscribeWaits = next.subscribeDelegatedWaits((pending) => {
        if (service !== next || lifetime.signal.aborted) return;
        permissionWait(
          pending.some((wait) => wait.delegationId === result.delegationId && wait.childSessionId === childSessionId),
        );
      });
    } catch (error) {
      if (!lifetime.signal.aborted && !attempt?.signal.aborted) fail(error);
    }
  }
  const unsubscribeReady = pi.events.on("permissions:ready", () => {
    void connectPermissions();
  });

  function tick(): void {
    if (!ready) {
      if (!service && Date.now() >= startupDeadline)
        throw new Error("Permission service unavailable; no task or tools enabled");
      return;
    }
    if (service?.getDelegationState().status !== "ready") throw new Error("Permission delegation is no longer ready");
    saveState();
    if (!started && optionalJSON(join(dir, "start.json"))) {
      // At-most-once kickoff: an interrupted delivery requires explicit operator follow-up.
      writeJSON(join(dir, "started.json"), { at: Date.now() });
      started = true;
      // Custom messages bypass before_agent_start, where the configured instructions are applied.
      pi.sendUserMessage(assignment.task, { deliverAs: "followUp", expandPromptTemplates: false });
    }
    for (const { value } of letters<Message>(dir, "to-child", { skip: (id) => seen.has(id) })) {
      validateMessage(value);
      if (value.kind !== "guidance") throw new Error("Unexpected child mailbox message kind");
      pi.sendUserMessage(`Parent guidance:\n${value.text}`, { deliverAs: "followUp", expandPromptTemplates: false });
      seen.add(value.id);
      writeJSON(join(dir, "seen-child.json"), [...seen]);
    }
  }

  pi.on("session_start", (_event, ctx) => {
    context = ctx;
    pi.setActiveTools([]);
    try {
      privateDir(dir);
      assignment = readAssignment(dir);
      validateSchema(assignment.output);
      if (assignment.cwd !== ctx.cwd || ctx.mode !== "tui")
        throw new Error("Child requires its assigned cwd and interactive Pi TUI");
      if (`${ctx.model?.provider}/${ctx.model?.id}` !== assignment.agent.model)
        throw new Error(`Requested model was not selected: ${assignment.agent.model}`);
      allowed = new Set([...assignment.agent.tools, ...PROTOCOL_TOOLS]);
      started = Boolean(optionalJSON(join(dir, "started.json")));
      const delivered = optionalJSON<string[]>(join(dir, "seen-child.json"));
      if (delivered !== undefined) {
        validate(idsSchema, delivered);
        for (const id of delivered) seen.add(id);
      }
      registerChildTools();
      // Registration refreshes Pi's registry and can reactivate configured tools.
      pi.setActiveTools([]);
      const file = pi.getFlag("shepard-permission-service");
      if (typeof file !== "string" || !file) throw new Error("Missing permission service entrypoint");
      startupDeadline = Date.now() + 10000;
      activity("blocked");
      provider = import(pathToFileURL(file).href);
      // Do not await: the permission extension's session_start may still be queued.
      void connectPermissions();
      // ponytail: poll local mailboxes; use a socket if measured 21-child I/O becomes material.
      timer = setInterval(() => {
        try {
          tick();
        } catch (error) {
          fail(error);
        }
      }, 500);
      timer.unref();
    } catch (error) {
      fail(error);
    }
  });

  function fail(error: unknown): void {
    ready = false;
    failure = String(error);
    lifetime.abort();
    unsubscribeWaits?.();
    unsubscribeWaits = undefined;
    permissionWait(false);
    pi.setActiveTools([]);
    if (timer) clearInterval(timer);
    state = { activity: "error", at: Date.now(), error: failure };
    saveState();
    reportIncomplete(`Child error: ${failure}`);
    context?.ui.notify(failure, "error");
  }

  function registerChildTools(): void {
    pi.registerTool({
      name: "shepard_contact",
      label: "Contact parent",
      description: "Send progress or ask the parent a blocking question. Never request permission approval here.",
      parameters: Type.Object(
        {
          kind: Type.String({ enum: ["progress", "question"] }),
          message: Type.String({ minLength: 1, maxLength: 32000 }),
        },
        { additionalProperties: false },
      ),
      async execute(_id, params, signal) {
        if (!ready) throw new Error(failure);
        const id = post(dir, "to-parent", { kind: params.kind, text: params.message });
        if (params.kind === "progress")
          return { content: [{ type: "text", text: `Progress queued: ${id}` }], details: { id } };
        questionWaits++;
        activity("blocked");
        try {
          const result = await answer<{ text: string }>("question-answers", id, questionAnswer, signal);
          return {
            content: [{ type: "text", text: `Parent reply:\n${result.text}` }],
            details: { id },
          };
        } finally {
          questionWaits--;
          if (!lifetime.signal.aborted) activity("working");
        }
      },
    });
    pi.registerTool({
      name: "shepard_complete",
      label: "Complete assigned task",
      description: "Explicitly finish the assigned task and deliver its result. This leaves the Pi session open.",
      parameters: Type.Object({ result: Type.Unsafe(assignment.output) }, { additionalProperties: false }),
      async execute(_id, params) {
        if (!ready) throw new Error(failure);
        complete(dir, assignment, params.result);
        return {
          content: [{ type: "text", text: "Task completed. Session remains available for the operator." }],
          details: {},
          terminate: true,
        };
      },
    });
  }

  pi.on("agent_start", () => {
    if (ready) activity("working");
  });
  pi.on("agent_settled", () => {
    if (ready) activity("idle");
  });
  pi.on("session_shutdown", () => {
    ready = false;
    lifetime.abort();
    unsubscribeReady();
    unsubscribeWaits?.();
    permissionWait(false);
    pi.setActiveTools([]);
    if (timer) clearInterval(timer);
    activity("closed");
  });
}
