import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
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
type HerdrCommand = (args: string[]) => Promise<unknown>;
const herdrCommand: HerdrCommand = async (args) => {
  const { stdout } = await promisify(execFile)("herdr", args, {
    timeout: 35_000,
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
export interface PaneAdapter {
  open(
    input: {
      binding: Binding;
      agent: AgentDefinition;
      cwd: string;
      directory: string;
    },
    owned: (paneId: string) => void,
  ): Promise<void>;
  close(paneId: string): Promise<void>;
}
export class Herdr implements PaneAdapter {
  private command: HerdrCommand;
  private caller: { env?: string; pane?: string };
  constructor(command = herdrCommand, caller = { env: process.env.HERDR_ENV, pane: process.env.HERDR_PANE_ID }) {
    this.command = command;
    this.caller = caller;
  }
  async open(
    { binding, agent, cwd, directory }: Parameters<PaneAdapter["open"]>[0],
    owned: (paneId: string) => void,
  ): Promise<void> {
    if (this.caller.env !== "1" || !this.caller.pane)
      throw new Error("Shepard requires a Herdr-managed parent pane (HERDR_ENV=1 and HERDR_PANE_ID)");
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const instructions = join(directory, binding.taskId + ".md");
    await writeFile(
      instructions,
      agent.instructions +
        "\n\nUse shepard_progress for progress, shepard_ask for blocking parent questions, and shepard_complete with your final text response. Assistant text and idleness do not complete your assigned task. Permissions are handled separately by pi-permission-system.\n",
      { mode: 0o600 },
    );
    const response = await this.command([
      "pane",
      "split",
      "--pane",
      this.caller.pane,
      "--direction",
      "down",
      "--cwd",
      cwd,
      "--no-focus",
      "--env",
      "SHEPARD_BINDING=" + JSON.stringify(binding),
      "--env",
      "PI_PERMISSION_DELEGATION_REQUIRED=1",
    ]);
    const paneId = (response as { result?: { pane?: { pane_id?: unknown } } })?.result?.pane?.pane_id;
    if (typeof paneId !== "string") throw new Error("Herdr pane creation did not return result.pane.pane_id");
    owned(paneId);
    const slash = agent.model.indexOf("/");
    await this.command([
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
    ]);
  }
  async close(paneId: string): Promise<void> {
    await this.command(["pane", "close", paneId]);
  }
}
