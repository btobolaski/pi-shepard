import * as fs from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Type } from "typebox";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import child, { PROTOCOL_TOOLS } from "./child.ts";
import {
  agentAssignment,
  boundedJSON,
  idRegex,
  letters,
  mailbox,
  optionalJSON,
  post,
  privateDir,
  readAssignment,
  readConfig,
  readJSON,
  summary,
  validId,
  validateMessage,
  workflowAssignment,
  writeJSON,
  type Assignment,
  type Config,
  type Message,
} from "./core.ts";
import { herdrEnvironment, launchPane } from "./herdr.ts";

export function childArgs(
  assignment: Assignment,
  permissionExtension: string,
  extension = fileURLToPath(import.meta.url),
): string[] {
  const slash = assignment.agent.model.indexOf("/");
  return [
    "--no-extensions",
    "--no-skills",
    "--no-prompt-templates",
    "--no-context-files",
    "--no-approve",
    // Pi filters the registry itself, including tools registered later by extensions.
    "--tools",
    [...new Set([...assignment.agent.tools, ...PROTOCOL_TOOLS])].join(","),
    "--shepard-permission-service",
    join(dirname(permissionExtension), "service.ts"),
    "--provider",
    assignment.agent.model.slice(0, slash),
    "--model",
    assignment.agent.model.slice(slash + 1),
    "-e",
    extension,
    "-e",
    permissionExtension,
    ...(assignment.agent.extensions ?? []).flatMap((path) => ["-e", path]),
  ];
}

function preview(text: string, location: string): string {
  const limit = 24000;
  const points = Array.from(text);
  return points.length <= limit ? text : `${points.slice(0, limit).join("")}\n[Truncated; full records: ${location}]`;
}

export default function shepard(pi: ExtensionAPI): void {
  if (process.env.PI_SHEPARD_RUN_DIR) {
    child(pi, process.env.PI_SHEPARD_RUN_DIR);
    return;
  }
  let config: Config | undefined;
  let root: string | undefined;
  let context: ExtensionContext | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  const seen = new Set<string>();
  const notices = new Set<string>();
  pi.registerFlag("shepard-config", { type: "string", description: "Operator-owned Shepard JSON configuration" });

  function directories(): string[] {
    if (!root) return [];
    const folder = root;
    return fs
      .readdirSync(folder)
      .sort()
      .flatMap((name) => {
        const dir = join(folder, name);
        return idRegex.test(name) && fs.lstatSync(dir).isDirectory() ? [dir] : [];
      });
  }
  function runDir(id: string): string {
    if (!root) throw new Error("Shepard is not initialized");
    const dir = join(root, validId(id));
    const assignment = readAssignment(dir);
    if (assignment.id !== id || assignment.parentSession !== context?.sessionManager.getSessionId())
      throw new Error("Run is not owned by this parent session");
    return dir;
  }
  function notify(id: string, text: string): void {
    if (seen.has(id)) return;
    pi.sendMessage(
      { customType: "shepard-event", content: text, display: true, details: { id } },
      { triggerTurn: true, deliverAs: "followUp" },
    );
    seen.add(id);
    pi.appendEntry("shepard-seen", { id });
  }
  function reportError(file: string, error: unknown): void {
    const text = `${file}: ${String(error)}`;
    if (!notices.has(text)) {
      context?.ui.notify(`Shepard mailbox error: ${text}`, "error");
      notices.add(text);
    }
  }
  function tick(): void {
    let incomplete = 0;
    for (const dir of directories()) {
      const id = basename(dir);
      try {
        if (!seen.has(`${id}:complete`)) {
          const result = optionalJSON<{ result: unknown }>(join(dir, "result.json"));
          if (result)
            notify(
              `${id}:complete`,
              `Shepard ${id} explicitly completed its task:\n${preview(boundedJSON(result.result), join(dir, "result.json"))}`,
            );
          else incomplete++;
        }
        for (const { file, value } of letters<Message>(dir, "to-parent", {
          onError: reportError,
          skip: (letterId) => seen.has(`${id}:${letterId}`),
        })) {
          try {
            validateMessage(value);
            if (value.kind !== "question" && value.kind !== "progress")
              throw new Error("Unexpected parent mailbox message kind");
            const reply =
              value.kind === "question"
                ? `\nReply using shepard_message(${JSON.stringify({ id, question: value.id, message: "<your reply>" })}). Replace only message; copy both IDs unchanged, including the numeric prefix.`
                : "";
            notify(
              `${id}:${value.id}`,
              `Shepard ${value.kind}\nRun ID (id): ${id}\n${value.kind === "question" ? "Question ID (question)" : "Message ID"}: ${value.id}\n${value.text}${reply}`,
            );
          } catch (error) {
            reportError(file, error);
          }
        }
      } catch (error) {
        reportError(dir, error);
      }
    }
    context?.ui.setStatus("shepard", `${incomplete} incomplete`);
  }
  function toolResult(value: unknown) {
    return {
      content: [{ type: "text" as const, text: preview(JSON.stringify(value, null, 2), "the run directory") }],
      details: {},
    };
  }
  async function launch(assignment: Assignment, signal?: AbortSignal) {
    if (!root || !config) throw new Error("Shepard is not initialized");
    herdrEnvironment();
    const dir = join(root, assignment.id);
    privateDir(dir);
    writeJSON(join(dir, "assignment.json"), assignment);
    try {
      await launchPane(dir, assignment.cwd, childArgs(assignment, config.permissionExtension), signal);
    } catch (error) {
      writeJSON(join(dir, "launch-error.json"), { error: String(error) });
      throw new Error(
        `${String(error)}\nRun ${assignment.id}; inspect ${dir}. Pane is preserved; do not blindly retry.`,
      );
    }
    return toolResult(summary(dir));
  }

  pi.on("session_start", (_event, ctx) => {
    context = ctx;
    try {
      const flag = pi.getFlag("shepard-config");
      if (!flag && !ctx.isProjectTrusted())
        throw new Error("Trust this project or pass --shepard-config explicitly before loading its configuration");
      const file = resolve(ctx.cwd, typeof flag === "string" ? flag : "shepard.json");
      config = readConfig(file);
      const pathFromConfig = (path: string) => fs.realpathSync(isAbsolute(path) ? path : resolve(dirname(file), path));
      config.permissionExtension = pathFromConfig(config.permissionExtension);
      for (const agent of Object.values(config.agents)) agent.extensions = agent.extensions?.map(pathFromConfig);
      root = join(
        process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent"),
        "shepard",
        validId(ctx.sessionManager.getSessionId()),
      );
      privateDir(root);
      for (const entry of ctx.sessionManager.getEntries()) {
        if (entry.type === "custom" && entry.customType === "shepard-seen") {
          const data = entry.data as { id?: string };
          if (typeof data?.id === "string") seen.add(data.id);
        }
      }
      registerParentTools();
      timer = setInterval(() => {
        try {
          tick();
        } catch (error) {
          reportError(root ?? ctx.cwd, error);
        }
      }, 500);
      timer.unref();
    } catch (error) {
      if (timer) clearInterval(timer);
      timer = undefined;
      config = undefined;
      root = undefined;
      context = undefined;
      ctx.ui.setStatus("shepard", undefined);
      ctx.ui.notify(`Shepard disabled: ${String(error)}`, "error");
    }
  });

  function registerParentTools(): void {
    if (!config) return;
    pi.registerTool({
      name: "shepard_delegate",
      label: "Delegate to an interactive agent",
      description: `Launch a configured Pi child in a background Herdr tab. Agents: ${Object.keys(config.agents).join(", ")}. Returns after startup, not task completion. Messages, completion and stopped-incomplete notices arrive automatically; end your turn to wait, do not poll.`,
      parameters: Type.Object(
        { agent: Type.String(), task: Type.String({ minLength: 1, maxLength: 32000 }) },
        { additionalProperties: false },
      ),
      async execute(_id, params, signal, _update, ctx) {
        if (!config) throw new Error("Shepard disabled");
        return launch(
          agentAssignment(config, params.agent, params.task, ctx.sessionManager.getSessionId(), ctx.cwd),
          signal,
        );
      },
    });
    for (const [name, workflow] of Object.entries(config.workflows)) {
      const tool = `shepard_workflow_${name}`;
      pi.registerTool({
        name: tool,
        label: `Workflow: ${name}`,
        description: `Run the operator-defined ${name} workflow in an interactive child. Only declared inputs are accepted. Messages, completion and stopped-incomplete notices arrive automatically; end your turn to wait, do not poll.`,
        parameters: Type.Unsafe(workflow.input),
        async execute(_id, input, signal, _update, ctx) {
          if (!config) throw new Error("Shepard disabled");
          return launch(workflowAssignment(config, name, input, ctx.sessionManager.getSessionId(), ctx.cwd), signal);
        },
      });
    }
    pi.registerTool({
      name: "shepard_status",
      label: "Delegation status",
      description:
        "Retrieve task results and activity on demand, not in a polling loop: child events arrive automatically. Only explicit completion signals task success; idle/closed/error without completion needs attention, not more waiting. Stale activity is unknown. Lists up to 50 runs in run-ID order, not recency order.",
      parameters: Type.Object({ id: Type.Optional(Type.String()) }, { additionalProperties: false }),
      async execute(_id, params) {
        if (params.id) return toolResult(summary(runDir(params.id)));
        const dirs = directories();
        return toolResult({ total: dirs.length, runs: dirs.slice(-50).map(summary) });
      },
    });
    pi.registerTool({
      name: "shepard_message",
      label: "Guide or reply to child",
      description:
        "Send guidance or answer a child question. Cannot decide permissions. id is always the run ID. For a blocking reply, copy the shepard_message call supplied in the question notification and replace only message. Omit question for follow-up guidance.",
      parameters: Type.Object(
        {
          id: Type.String({
            description: "Run ID returned by delegation or labeled Run ID in a notification. Never the question ID.",
          }),
          message: Type.String({ minLength: 1, maxLength: 32000 }),
          question: Type.Optional(
            Type.String({
              description:
                "For replies only: copy the entire Question ID from the notification, including its numeric prefix. Do not extract just the UUID. Omit for guidance.",
            }),
          ),
        },
        { additionalProperties: false },
      ),
      async execute(_id, params) {
        const dir = runDir(params.id);
        if (params.question) {
          const question = readJSON<Message>(join(mailbox(dir, "to-parent"), `${validId(params.question)}.json`));
          validateMessage(question);
          if (question.kind !== "question" || question.id !== params.question) throw new Error("Not a child question");
          writeJSON(join(mailbox(dir, "question-answers"), `${params.question}.json`), { text: params.message });
        } else post(dir, "to-child", { kind: "guidance", text: params.message });
        return toolResult({ queued: true });
      },
    });
  }

  pi.on("before_agent_start", () => {
    if (!root) return;
    const dirs = directories();
    return {
      message: {
        customType: "shepard-roster",
        content: `Delegation records: ${root}\n${dirs.length} runs. Use shepard_status for results, shepard_message for guidance. Permission requests are handled by pi-permission-system's native human dialogs, never by the parent agent. Idle/closed panes are not task completion. Messages, completions and stopped-incomplete notices arrive automatically. End your turn to wait; do not poll shepard_status. Report attention notices or inspect the child rather than waiting indefinitely.`,
        display: false,
      },
    };
  });
  pi.on("session_shutdown", () => {
    if (timer) clearInterval(timer);
    context?.ui.setStatus("shepard", undefined);
  });
}
