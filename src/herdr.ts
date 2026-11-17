import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import type { AgentDefinition } from "./catalog.ts";
import type { Binding } from "./bridge.ts";
import { errorText } from "./types.ts";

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
export interface PaneAdapter {
  /** Validate parent identity once per admitted child, before allocating launch resources. */
  checkParent(): void;
  open(
    input: {
      binding: Binding;
      agent: AgentDefinition;
      cwd: string;
      directory: string;
      /** Gates start attempts/delays after pane ownership; never aborts a handed-off command. */
      signal?: AbortSignal;
    },
    owned: (paneId: string) => void,
  ): Promise<void>;
  close(paneId: string): Promise<void>;
}
type ParentIdentity = { env?: string; pane?: string; workspace?: string };
export class Herdr implements PaneAdapter {
  private command: HerdrCommand;
  private caller: ParentIdentity;
  constructor(
    command = herdrCommand,
    caller: ParentIdentity = {
      env: process.env.HERDR_ENV,
      pane: process.env.HERDR_PANE_ID,
      workspace: process.env.HERDR_WORKSPACE_ID,
    },
  ) {
    this.command = command;
    this.caller = caller;
  }
  checkParent(): void {
    this.parentWorkspace();
  }
  private parentWorkspace(): string {
    const { env, pane, workspace } = this.caller;
    if (env !== "1" || !pane || !workspace)
      throw new Error(
        "Launch the parent Pi in a Herdr-managed pane with HERDR_ENV=1 and nonempty HERDR_PANE_ID and HERDR_WORKSPACE_ID",
      );
    return workspace;
  }
  async open(
    { binding, agent, cwd, directory, signal }: Parameters<PaneAdapter["open"]>[0],
    owned: (paneId: string) => void,
  ): Promise<void> {
    const workspace = this.parentWorkspace();
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const instructions = join(directory, binding.taskId + ".md");
    await writeFile(
      instructions,
      agent.instructions +
        "\n\nUse shepard_progress for progress, shepard_ask for blocking parent questions, and shepard_complete with your final text response. Assistant text and idleness do not complete your assigned task. Permissions are handled separately by pi-permission-system.\n",
      { mode: 0o600 },
    );
    const response = await this.command([
      "tab",
      "create",
      "--cwd",
      cwd,
      "--no-focus",
      "--env",
      "SHEPARD_BINDING=" + JSON.stringify(binding),
      "--env",
      "PI_PERMISSION_DELEGATION_REQUIRED=1",
      "--workspace",
      workspace,
    ]);
    const paneId = (response as { result?: { root_pane?: { pane_id?: unknown } } })?.result?.root_pane?.pane_id;
    if (typeof paneId !== "string") throw new Error("Herdr tab creation did not return result.root_pane.pane_id");
    owned(paneId);
    const slash = agent.model.indexOf("/");
    const args = [
      "agent",
      "start",
      "shp-" + binding.taskId.slice(0, 24),
      "--kind",
      "pi",
      "--pane",
      paneId,
      "--",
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
  async close(paneId: string): Promise<void> {
    await this.command(["pane", "close", paneId]);
  }
}
