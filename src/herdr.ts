import net from "node:net";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { MAX_BYTES, readChildState, writeJSON } from "./core.ts";

interface HerdrResult {
  type?: string;
  root_pane?: { pane_id?: string };
  tab?: { tab_id?: string };
  agent?: { pane_id?: string; terminal_id?: string };
}

export function rpc(
  socketPath: string,
  method: string,
  params: Record<string, unknown> = {},
  timeout = 10000,
  signal?: AbortSignal,
): Promise<HerdrResult> {
  return new Promise((resolve, reject) => {
    const id = randomUUID();
    const socket = net.createConnection({ path: socketPath, signal });
    let buffer = "";
    const timer = setTimeout(() => finish(new Error(`Herdr ${method} timed out; delivery may have occurred`)), timeout);
    function finish(error?: Error, result?: HerdrResult) {
      clearTimeout(timer);
      socket.destroy();
      if (error) reject(error);
      else if (result) resolve(result);
    }
    socket.setEncoding("utf8");
    socket.on("error", (error) => finish(error));
    socket.on("end", () => finish(new Error(`Herdr ${method} disconnected`)));
    socket.on("connect", () => socket.write(`${JSON.stringify({ id, method, params })}\n`));
    socket.on("data", (data: string) => {
      buffer += data;
      if (Buffer.byteLength(buffer) > MAX_BYTES) return finish(new Error("Herdr response exceeds 128 KiB"));
      // JSON records are LF-delimited; readline would also split valid bare-CR whitespace.
      const newline = buffer.indexOf("\n");
      if (newline < 0) return;
      try {
        if (buffer.length !== newline + 1) throw new Error("Unexpected data after Herdr response");
        const response = JSON.parse(buffer.slice(0, newline));
        if (response.id !== id) throw new Error("Herdr response identity mismatch");
        if (response.error) throw new Error(JSON.stringify(response.error));
        if (!response.result || typeof response.result !== "object") throw new Error("Herdr response missing result");
        finish(undefined, response.result);
      } catch (error) {
        finish(error as Error);
      }
    });
  });
}

export function herdrEnvironment(env = process.env): { socket: string; workspace: string } {
  if (env.HERDR_ENV !== "1" || !env.HERDR_SOCKET_PATH || !env.HERDR_WORKSPACE_ID) {
    throw new Error("Start the parent inside a Herdr workspace; no focused-session fallback is allowed");
  }
  return { socket: env.HERDR_SOCKET_PATH, workspace: env.HERDR_WORKSPACE_ID };
}

export async function launchPane(dir: string, cwd: string, args: string[], signal?: AbortSignal): Promise<void> {
  const { socket, workspace } = herdrEnvironment();
  signal?.throwIfAborted();
  const created = await rpc(
    socket,
    "tab.create",
    {
      workspace_id: workspace,
      cwd,
      label: `shepard-${dir.slice(-8)}`,
      focus: false,
      env: { PI_SHEPARD_RUN_DIR: dir, PI_PERMISSION_DELEGATION_REQUIRED: "1" },
    },
    10000,
    signal,
  );
  const pane = created.root_pane?.pane_id;
  const tab = created.tab?.tab_id;
  if (created.type !== "tab_created" || typeof pane !== "string" || typeof tab !== "string") {
    throw new Error("Herdr did not return a tab and root pane; inspect Herdr before retrying");
  }
  writeJSON(join(dir, "placement.json"), { workspace, pane, tab });
  const name = `shepard-${randomUUID().slice(0, 20)}`;
  // A new pane can exist before its shell is ready. Retry only this explicit rejection.
  // Compatibility target: installed Herdr 0.9.0; recheck this prose matcher on upgrades.
  const deadline = Date.now() + 10000;
  for (;;) {
    signal?.throwIfAborted();
    try {
      const result = await rpc(
        socket,
        "agent.start",
        { name, kind: "pi", pane_id: pane, args, timeout_ms: 30000 },
        35000,
        signal,
      );
      if (result.type !== "agent_started" || result.agent?.pane_id !== pane)
        throw new Error("Herdr agent identity mismatch");
      writeJSON(join(dir, "placement.json"), { workspace, pane, tab, name, terminal: result.agent.terminal_id });
      break;
    } catch (error) {
      if (!String(error).includes("is not an available shell") || Date.now() >= deadline) throw error;
      await delay(100, undefined, { signal });
    }
  }
  const readyDeadline = Date.now() + 10000;
  for (;;) {
    signal?.throwIfAborted();
    const state = readChildState(dir);
    if (state?.activity === "ready") break;
    if (state?.error) throw new Error(state.error);
    if (Date.now() >= readyDeadline)
      throw new Error("Child handshake timed out; no task sent. Inspect the preserved pane");
    await delay(100, undefined, { signal });
  }
  writeJSON(join(dir, "start.json"), { start: true });
}
