import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { access, constants, mkdir, stat, writeFile } from "node:fs/promises";
import { delimiter, isAbsolute, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import type { AgentDefinition } from "./catalog.ts";
import type { Binding } from "./bridge.ts";
import { errorText, type OwnedResource } from "./types.ts";

/** Deliberate native-configuration test seam, also used by the launcher. */
export const protocolTools = ["shepard_progress", "shepard_ask", "shepard_complete"];
/** Deliberate test seam: append protocol tools without rewriting Pi's native selection semantics. */
export function nativeTools(entries: string[]): string {
  const modifiers = /(^|,)\s*[+-]/.test(entries.join(","));
  return [...entries, ...protocolTools.map((name) => (modifiers ? "+" + name : name))].join(",");
}
type HerdrCommand = (args: string[], options?: { timeout: number }) => Promise<unknown>;
const herdrCommand: HerdrCommand = async (args, options) => {
  const { stdout } = await promisify(execFile)("herdr", args, {
    timeout: options?.timeout ?? 35_000,
    maxBuffer: 1024 * 1024,
  });
  // Herdr command errors exit nonzero with stderr; execFile already rejects them.
  try {
    return JSON.parse(stdout);
  } catch (error) {
    throw new Error("Herdr returned invalid JSON: " + errorText(error), {
      cause: error,
    });
  }
};
function paneBusy(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const native = error as { code?: unknown; killed?: unknown; signal?: unknown; stderr?: unknown };
  if (native.code !== 1 || native.killed || native.signal != null || typeof native.stderr !== "string") return false;
  try {
    return JSON.parse(native.stderr)?.error?.code === "agent_pane_busy";
  } catch {
    return false;
  }
}
type CoreCommand = (program: string, args: string[], input: string, timeout: number) => Promise<string>;
const coreCommand: CoreCommand = async (program, args, input, timeout) => {
  const pending = promisify(execFile)(program, args, { timeout, killSignal: "SIGKILL", maxBuffer: 1024 * 1024 });
  // An early exit can break stdin; the bounded command or missing reply reports the failure.
  pending.child.stdin?.on("error", () => {}).end(input);
  return (await pending).stdout;
};

async function piExecutable(signal?: AbortSignal): Promise<string> {
  for (const directory of process.env.PATH?.split(delimiter) ?? []) {
    signal?.throwIfAborted();
    // Do not collapse '..' before the filesystem has followed any preceding symlink.
    const prefix = isAbsolute(directory) ? directory : process.cwd() + (directory ? sep + directory : "");
    const path = prefix + (prefix.endsWith(sep) ? "" : sep) + "pi";
    try {
      if (!(await stat(path)).isFile()) continue;
      await access(path, constants.X_OK);
      return path;
    } catch {
      // Search PATH just as for a bare Pi command.
    }
  }
  signal?.throwIfAborted();
  throw new Error("Cannot find an executable pi on the parent Pi's PATH for Herdr core launch");
}

type CoreTerminal = {
  address?: unknown;
  parent?: unknown;
  labels?: { "shepard.task"?: unknown };
  state?: unknown;
  reason?: unknown;
};
// The address shape excludes remote targets; the task label (and launch parent) establish ownership.
const localAddress = (address: unknown): address is string =>
  typeof address === "string" && /^t[0-9a-z]+$/.test(address);
function terminalState({ state, reason }: CoreTerminal) {
  if (state !== "live" && state !== "finished") return undefined;
  if (reason === "spawn_pending") return "pending";
  if (reason != null && (state === "live" || typeof reason !== "string")) return undefined;
  return state;
}

export interface NativeAdapter {
  /** Validate parent identity once per admitted child, before allocating launch resources. */
  checkParent(): void;
  open(
    input: {
      binding: Binding;
      agent: AgentDefinition;
      cwd: string;
      directory: string;
      /** Gates native starts and TUI retry delays; never aborts a handed-off command. */
      signal?: AbortSignal;
    },
    owned: (resource: OwnedResource) => void,
  ): Promise<void>;
  close(resource: OwnedResource, taskId: string): Promise<void>;
}
type ParentIdentity = { terminal?: string; env?: string; pane?: string; workspace?: string };
type ParentHost = { kind: "core"; terminal: string } | { kind: "tui"; workspace: string };
export class Herdr implements NativeAdapter {
  private command: HerdrCommand;
  private readonly host?: ParentHost;
  private core: CoreCommand;
  constructor(
    command = herdrCommand,
    caller: ParentIdentity = {
      terminal: process.env.HC_TERMINAL_ID,
      env: process.env.HERDR_ENV,
      pane: process.env.HERDR_PANE_ID,
      workspace: process.env.HERDR_WORKSPACE_ID,
    },
    core: CoreCommand = coreCommand,
  ) {
    this.command = command;
    const { terminal, env, pane, workspace } = caller;
    if (terminal) this.host = { kind: "core", terminal };
    else if (env === "1" && pane && workspace) this.host = { kind: "tui", workspace };
    this.core = core;
  }
  checkParent(): void {
    this.parentHost();
  }
  private parentHost(): ParentHost {
    if (!this.host)
      throw new Error(
        "Launch the parent Pi in a managed core terminal with nonempty HC_TERMINAL_ID or in a Herdr-managed pane with HERDR_ENV=1 and nonempty HERDR_PANE_ID and HERDR_WORKSPACE_ID",
      );
    return this.host;
  }
  async open(
    { binding, agent, cwd, directory, signal }: Parameters<NativeAdapter["open"]>[0],
    owned: (resource: OwnedResource) => void,
  ): Promise<void> {
    const host = this.parentHost();
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const instructions = join(directory, binding.taskId + ".md");
    await writeFile(
      instructions,
      agent.instructions +
        "\n\nUse shepard_progress for progress, shepard_ask for blocking parent questions, and shepard_complete with your final text response. Assistant text and idleness do not complete your assigned task. Permissions are handled separately by pi-permission-system.\n",
      { mode: 0o600 },
    );
    const env = { SHEPARD_BINDING: JSON.stringify(binding), PI_PERMISSION_DELEGATION_REQUIRED: "1" };
    const slash = agent.model.indexOf("/");
    const piArgs = [
      "--session-id",
      binding.sessionId,
      "--provider",
      agent.model.slice(0, slash),
      "--model",
      agent.model.slice(slash + 1),
      "--tools",
      nativeTools(agent.tools),
      "--append-system-prompt",
      instructions,
      "-e",
      fileURLToPath(new URL("./index.ts", import.meta.url)),
    ];
    if (host.kind === "core") {
      const parent = host.terminal;
      // Bare "pi" can select an operator template and turn every flag into a first message.
      const executable = await piExecutable(signal);
      signal?.throwIfAborted();
      const result = await this.coreTerminal("run", {
        argv: [executable, ...piArgs],
        cwd,
        env,
        parent,
        labels: { "shepard.task": binding.taskId },
        no_notify: true,
      });
      if (
        !localAddress(result.address) ||
        result.address === parent ||
        result.parent !== parent ||
        result.labels?.["shepard.task"] !== binding.taskId
      )
        throw new Error("Herdr core launch returned no verifiable owned child terminal");
      const state = terminalState(result);
      owned({ kind: "terminal", id: result.address, open: state !== "finished" });
      if (!state) throw new Error("Herdr core launch returned malformed terminal state");
      if (state === "pending") throw new Error("Herdr core child spawn is pending; startup unconfirmed");
      if (state !== "live") throw new Error("Herdr core child is not live after launch");
      return;
    }
    let response: unknown;
    try {
      response = await this.command([
        "tab",
        "create",
        "--cwd",
        cwd,
        "--no-focus",
        "--env",
        "SHEPARD_BINDING=" + env.SHEPARD_BINDING,
        "--env",
        "PI_PERMISSION_DELEGATION_REQUIRED=" + env.PI_PERMISSION_DELEGATION_REQUIRED,
        "--workspace",
        host.workspace,
      ]);
    } catch (error) {
      // execFile errors can carry the full command line and its binding.
      const native = error as { code?: unknown; killed?: boolean } | undefined;
      if (native?.code === "ENOENT") throw new Error("Herdr tab creation failed: herdr not found");
      const reason = native?.killed === true ? "command timed out" : "command failed";
      throw new Error("Herdr tab creation failed: " + reason + "; native result unconfirmed");
    }
    const paneId = (response as { result?: { root_pane?: { pane_id?: unknown } } })?.result?.root_pane?.pane_id;
    if (typeof paneId !== "string" || !paneId)
      throw new Error("Herdr tab creation did not return result.root_pane.pane_id");
    owned({ kind: "pane", id: paneId, open: true });
    const args = [
      "agent",
      "start",
      "shp-" + binding.taskId.slice(0, 24),
      "--kind",
      "pi",
      "--pane",
      paneId,
      "--",
      ...piArgs,
    ];
    const deadline = performance.now() + 35_000;
    let lastBusy: unknown;
    for (;;) {
      signal?.throwIfAborted();
      const timeout = Math.floor(deadline - performance.now());
      // execFile treats timeout 0 as unbounded, so a sub-millisecond remainder must expire.
      if (timeout < 1)
        throw new Error("Herdr agent start exhausted its 35-second budget: " + errorText(lastBusy), {
          cause: lastBusy,
        });
      try {
        await this.command(args, { timeout });
        return;
      } catch (error) {
        if (!paneBusy(error)) throw error;
        lastBusy = error;
      }
      const remaining = deadline - performance.now();
      if (remaining >= 1) {
        try {
          await delay(Math.min(100, remaining), undefined, { signal });
        } catch (error) {
          signal?.throwIfAborted();
          throw error;
        }
      }
    }
  }
  private async coreTerminal(method: "run" | "get" | "kill", params: Record<string, unknown>): Promise<CoreTerminal> {
    const operation = "Herdr core terminal." + method;
    let stdout: string;
    try {
      stdout = await this.core(
        "hc",
        ["connect"],
        JSON.stringify({ jsonrpc: "2.0", id: 1, method: "terminal." + method, params }) + "\n",
        35_000,
      );
    } catch (error) {
      // Never surface raw stderr, RPC output or subprocess errors that could echo the request environment.
      const native = error as { code?: unknown; killed?: boolean } | undefined;
      const reason =
        native?.code === "ENOENT" ? "hc not found" : native?.killed ? "command timed out" : "hc connect failed";
      throw new Error(operation + ": " + reason + "; native result unconfirmed");
    }
    let reply;
    try {
      reply = JSON.parse(stdout);
    } catch {
      throw new Error(operation + " returned no valid JSON reply");
    }
    if (reply?.jsonrpc !== "2.0" || reply.id !== 1 || (Object.hasOwn(reply, "result") && Object.hasOwn(reply, "error")))
      throw new Error(operation + " returned an unexpected reply");
    if (Object.hasOwn(reply, "error")) {
      if (!reply.error || typeof reply.error !== "object" || Array.isArray(reply.error))
        throw new Error(operation + " returned an unexpected reply");
      const kind = reply.error.data?.kind;
      const known = ["spawn_failed", "not_found", "unavailable", "invalid_params", "config"];
      throw new Error(operation + " failed: " + (known.includes(kind) ? kind : "native RPC error"));
    }
    if (!reply.result || typeof reply.result !== "object" || Array.isArray(reply.result))
      throw new Error(operation + " returned no terminal result");
    return reply.result;
  }
  async close(resource: OwnedResource, taskId: string): Promise<void> {
    if (resource.kind === "pane") {
      await this.command(["pane", "close", resource.id]);
      return;
    }
    const target = { terminal: resource.id };
    const matches = (result: CoreTerminal) =>
      result.address === resource.id && result.labels?.["shepard.task"] === taskId;
    try {
      if (!localAddress(resource.id)) throw new Error("invalid local terminal address");
      const current = await this.coreTerminal("get", target);
      if (!matches(current)) throw new Error("task label or terminal address mismatch");
      const state = terminalState(current);
      if (!state) throw new Error("malformed terminal state");
      if (state === "finished") return;
    } catch (error) {
      throw new Error("Herdr core terminal ownership unconfirmed for " + resource.id + ": " + errorText(error));
    }
    const result = await this.coreTerminal("kill", target);
    const state = terminalState(result);
    if (!matches(result) || state !== "finished")
      throw new Error(
        "Herdr core terminal closure unconfirmed for " + resource.id + (state ? "" : ": malformed terminal state"),
      );
  }
}
