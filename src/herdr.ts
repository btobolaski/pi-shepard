import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { access, constants, mkdir, realpath, stat, writeFile } from "node:fs/promises";
import { delimiter, isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

import { DefaultPackageManager, getAgentDir, getPackageDir, SettingsManager } from "@earendil-works/pi-coding-agent";

import type { AgentDefinition } from "./catalog.ts";
import type { Binding } from "./bridge.ts";
import { errorText, type OwnedResource, type SessionName } from "./types.ts";

/** Deliberate native-configuration test seam, also used by the launcher. */
export const protocolTools = ["shepard_progress", "shepard_ask", "shepard_complete"];
/** Deliberate test seam: append protocol tools without rewriting Pi's native selection semantics. */
export function nativeTools(entries: string[]): string {
  const modifiers = /(^|,)\s*[+-]/.test(entries.join(","));
  return [...entries, ...protocolTools.map((name) => (modifiers ? "+" + name : name))].join(",");
}
export const nativeCommandTimeoutMs = 35_000;
type HerdrCommand = (args: string[], options?: { timeout: number }) => Promise<unknown>;
const herdrCommand: HerdrCommand = async (args, options) => {
  const { stdout } = await promisify(execFile)("herdr", args, {
    timeout: options?.timeout ?? nativeCommandTimeoutMs,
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
      signal?.throwIfAborted();
      await access(path, constants.X_OK);
      return path;
    } catch {
      // Search PATH just as for a bare Pi command.
    }
  }
  signal?.throwIfAborted();
  throw new Error("Cannot find an executable pi on the parent Pi's PATH for Herdr core launch");
}

type PaneProcessInfo = {
  pane_id?: unknown;
  shell_pid?: unknown;
  foreground_process_group_id?: unknown;
  foreground_processes?: unknown;
};
const validPid = (pid: unknown): pid is number => typeof pid === "number" && Number.isSafeInteger(pid) && pid > 0;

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

const protocolEntry = fileURLToPath(new URL("./index.ts", import.meta.url));
type Entry = { path: string; source?: string };
type ExtensionInventory = (cwd: string, signal?: AbortSignal) => Promise<Entry[]>;
// These Pi internals are not package exports. Ordinary launches do not need them.
const sdkModule = (entry: string) => import(pathToFileURL(join(getPackageDir(), "dist", entry)).href);
// Only known codes may cross the task-history boundary; SDK messages and arbitrary codes can contain a source URL.
function safeFileCode(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code && ["ELOCKED", "EACCES", "EPERM", "ENOENT", "ENOTDIR", "EISDIR"].includes(code) ? " (" + code + ")" : "";
}
async function userExtensions(cwd: string, signal?: AbortSignal): Promise<Entry[]> {
  const agentDir = getAgentDir();
  const settingsManager = SettingsManager.create(cwd, agentDir, { projectTrusted: false });
  const [failure] = settingsManager.drainErrors();
  if (failure) {
    const cause =
      failure.error instanceof SyntaxError
        ? "invalid Pi settings JSON"
        : "cannot load Pi settings" + safeFileCode(failure.error);
    throw new Error(`${failure.path ?? "Pi user settings"}: ${cause}`);
  }
  let names: string[];
  try {
    const registry = await sdkModule("extensions/index.js");
    names = registry.builtInExtensions.map(({ name }: { name: string }) => name);
    if (!names.every((name) => typeof name === "string" && name.trim())) throw new Error("invalid built-in name");
  } catch (error) {
    throw new Error("Unsupported Pi built-in registry: " + errorText(error), { cause: error });
  }
  signal?.throwIfAborted();
  const manager = new DefaultPackageManager({ cwd, agentDir, settingsManager, builtinExtensions: names });
  // SDK errors can quote private package URLs. Only a safe failure category belongs in task history.
  const { extensions } = await manager
    .resolve(async () => "error")
    .catch((error: unknown) => {
      if (error instanceof Error && error.message.startsWith("Missing source:"))
        throw new Error("Missing Pi package source; check that packages in user settings are installed");
      throw new Error(
        "Pi extension inventory resolution failed" + safeFileCode(error) + "; check package sources in user settings",
      );
    });
  return extensions
    .filter((entry) => entry.enabled && entry.metadata.scope === "user")
    .map(({ path, metadata }) => ({
      path,
      source: metadata.origin === "package" ? metadata.source : undefined,
    }));
}

async function sdkFunction(entry: string, name: string) {
  const module = await sdkModule(entry).catch((cause: unknown) => {
    throw new Error(`Unsupported Pi SDK: cannot load dist/${entry} for ${name}`, { cause });
  });
  if (typeof module[name] !== "function") throw new Error(`Unsupported Pi SDK: dist/${entry} does not export ${name}`);
  return module[name];
}

// Normalize only the shorthand comparison input. Pi's hosted-Git parser needs the undotted authority for tree refs
// and already decodes some transports, so normalize unreserved escapes before parsing, never after it.
function shorthandSource(source: string) {
  return source.replace(
    /^((?:git:\s*)?(?:[\w+-]+:\/\/)?(?:[^/@]*@)?(?:(?:ssh|www)\.)?github\.com)\.?([:/].*)$/i,
    (_, authority: string, tail: string) =>
      authority +
      tail.replace(/%[\da-f]{2}/gi, (escape) => {
        const char = String.fromCharCode(parseInt(escape.slice(1), 16));
        return /[\w.~-]/.test(char) ? char : escape;
      }),
  );
}

async function snapshotArgs(
  entries: Entry[],
  agent: AgentDefinition,
  diagnostic: (message: string) => void,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const shorthand = /^[\w-]+\/[\w.-]+$/;
  const repoSelectors = new Set(agent.disabledExtensions.filter((s) => shorthand.test(s)));
  let parseGitUrl: ((source: string) => { host: string; path: string } | null) | undefined;
  let jiti: { esmResolve(path: string, options: { try: true }): string | undefined } | undefined;
  const required = await realpath(protocolEntry);
  signal?.throwIfAborted();
  const protocolFile = await stat(required, { bigint: true });
  const fileStat = (id: string) => (id === required ? protocolFile : stat(id, { bigint: true }));
  const identity = (path: string) => (path === protocolEntry ? required : realpath(path));
  const paths = new Map<string, Set<string>>();
  const excluded = new Set<string>();
  const selectors = new Map<string, "unmatched" | "matched" | "required">(
    agent.disabledExtensions.map((s) => [s, "unmatched"]),
  );
  const inventory: Entry[] = [{ path: protocolEntry }, ...entries];
  for (const { path, source: rawSource } of inventory) {
    signal?.throwIfAborted();
    const source = rawSource?.trim();
    const builtin = path.startsWith("builtin:");
    if (!builtin && !isAbsolute(path)) throw new Error("Expected absolute Pi extension entry: " + path);
    const inventoryId = builtin ? path : await identity(path);
    let file = path,
      id = inventoryId,
      directoryAlias: string | undefined;
    signal?.throwIfAborted();
    let info = builtin ? undefined : await fileStat(id);
    if (info?.isDirectory()) {
      // Resolve as Pi's importer would, without importing the extension in the parent.
      signal?.throwIfAborted();
      // Pi's unbundled loader supplies package-name aliases, not ambient JITI_ALIAS redirects.
      // None of its package names match these absolute inventory paths.
      const resolver = (jiti ??= (await sdkFunction("core/extensions/jiti-loader.js", "createJiti"))(import.meta.url, {
        alias: {},
        moduleCache: false,
      }));
      signal?.throwIfAborted();
      const url = resolver.esmResolve(path, { try: true });
      if (url) {
        file = fileURLToPath(url);
        id = await identity(file);
        // Jiti can return the canonical child of a symlinked directory. Keep the inventoried spelling too.
        if (path !== inventoryId && file.startsWith(inventoryId + sep))
          directoryAlias = join(path, file.slice(inventoryId.length));
        signal?.throwIfAborted();
        info = await fileStat(id);
      }
    }
    let repo: string | undefined;
    if (repoSelectors.size && source && /^(?:git:|(?:https?|ssh):\/\/)/.test(source)) {
      signal?.throwIfAborted();
      const parse = (parseGitUrl ??= await sdkFunction("utils/git.js", "parseGitUrl"));
      const git = parse(shorthandSource(source));
      if (git && /^(?:ssh\.)?github\.com\.?$/i.test(git.host) && shorthand.test(git.path))
        repo = git.path.toLowerCase();
    }
    // Collapse hard links only to this installation's protocol file, not independent copies.
    const key = info?.dev === protocolFile.dev && info.ino === protocolFile.ino ? required : id;
    for (const [selector, state] of selectors) {
      if (
        selector !== path &&
        selector !== inventoryId &&
        selector !== directoryAlias &&
        selector !== file &&
        selector !== id &&
        selector !== source &&
        (!repoSelectors.has(selector) || selector.toLowerCase() !== repo)
      )
        continue;
      if (key === required) selectors.set(selector, "required");
      else {
        excluded.add(id);
        // Exclude the sibling without losing a required-entry notice for the same selector.
        if (state !== "required") selectors.set(selector, "matched");
      }
    }
    const aliases = paths.get(key) ?? new Set<string>();
    // A different hard-link path can break Shepard's relative imports. Use it to match, never to launch Shepard.
    if (key === id && (builtin || info?.isFile())) {
      aliases.add(id).add(file);
      if (directoryAlias) aliases.add(directoryAlias);
    }
    paths.set(key, aliases);
  }
  const args = ["--no-extensions"];
  signal?.throwIfAborted();
  const normalizePath = await sdkFunction("utils/paths.js", "normalizePath");
  for (const [id, aliases] of paths) {
    signal?.throwIfAborted();
    if (excluded.has(id)) continue;
    let argument = id;
    if (!id.startsWith("builtin:")) {
      if (!aliases.size) throw new Error("Pi extension snapshot requires a concrete entry file: " + id);
      // Prefer the canonical file, but a discovered alias can be the only spelling Pi loads unchanged.
      const safe = [...aliases].find(
        (path) => resolve(normalizePath(path, { trim: true, normalizeUnicodeSpaces: true })) === path,
      );
      if (!safe) throw new Error("Pi would normalize the extension entry path: " + JSON.stringify(id));
      argument = safe;
    }
    args.push("-e", argument);
  }
  for (const [selector, state] of selectors) {
    signal?.throwIfAborted();
    if (state !== "matched")
      diagnostic(
        `${agent.name}: disabledExtensions[${agent.disabledExtensions.indexOf(selector)}]: ${state === "required" ? "Shepard protocol entry is required" : state}`,
      );
  }
  return args;
}

export interface NativeAdapter {
  /** Validate parent identity once per admitted child, before allocating launch resources. */
  checkParent(): void;
  open(
    input: {
      binding: Binding;
      agent: AgentDefinition;
      name: SessionName;
      cwd: string;
      directory: string;
      /** Report nonfatal selector notices to the parent before native launch. */
      diagnostic: (message: string) => void;
      /** Gates preparation, notices, native starts and retry delays; never aborts a handed-off command. */
      signal?: AbortSignal;
    },
    owned: (resource: OwnedResource) => void,
  ): Promise<void>;
  /** Check the owned resource once, using the caller's remaining observation budget. */
  probeShutdown(resource: OwnedResource, taskId: string, timeout: number): Promise<boolean>;
  close(resource: OwnedResource, taskId: string): Promise<void>;
}
type ParentIdentity = { terminal?: string; env?: string; pane?: string; workspace?: string };
type ParentHost = { kind: "core"; terminal: string } | { kind: "tui"; workspace: string };
export class Herdr implements NativeAdapter {
  private command: HerdrCommand;
  private readonly host?: ParentHost;
  private core: CoreCommand;
  private readonly inventory: ExtensionInventory;
  constructor(
    command = herdrCommand,
    caller: ParentIdentity = {
      terminal: process.env.HC_TERMINAL_ID,
      env: process.env.HERDR_ENV,
      pane: process.env.HERDR_PANE_ID,
      workspace: process.env.HERDR_WORKSPACE_ID,
    },
    core: CoreCommand = coreCommand,
    /** Injectable snapshot reader; ordinary launches leave discovery to Pi. */
    inventory: ExtensionInventory = userExtensions,
  ) {
    this.inventory = inventory;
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
    { binding, agent, name, cwd, directory, signal, diagnostic }: Parameters<NativeAdapter["open"]>[0],
    owned: (resource: OwnedResource) => void,
  ): Promise<void> {
    const host = this.parentHost();
    signal?.throwIfAborted();
    const instructions = join(directory, binding.taskId + ".md");
    let extensionArgs = ["-e", protocolEntry];
    try {
      if (agent.disabledExtensions.length)
        extensionArgs = await snapshotArgs(await this.inventory(cwd, signal), agent, diagnostic, signal);
      signal?.throwIfAborted();
      await mkdir(directory, { recursive: true, mode: 0o700 });
      signal?.throwIfAborted();
      await writeFile(
        instructions,
        agent.instructions +
          "\n\nUse shepard_progress for progress, shepard_ask for blocking parent questions, and shepard_complete with your final text response. Assistant text and idleness do not complete your assigned task. Permissions are handled separately by pi-permission-system.\n",
        { mode: 0o600 },
      );
    } catch (error) {
      // No native command has been issued. A late preparation error must not replace cancellation.
      signal?.throwIfAborted();
      throw error;
    }
    const env = { SHEPARD_BINDING: JSON.stringify(binding), PI_PERMISSION_DELEGATION_REQUIRED: "1" };
    const slash = agent.model.indexOf("/");
    const piArgs = [
      "--session-id",
      binding.sessionId,
      "--name",
      name,
      "--provider",
      agent.model.slice(0, slash),
      "--model",
      agent.model.slice(slash + 1),
      "--tools",
      nativeTools(agent.tools),
      "--append-system-prompt",
      instructions,
      ...extensionArgs,
    ];
    if (host.kind === "core") {
      const parent = host.terminal;
      const parentEnv = { ...process.env };
      // Bare "pi" can select an operator template and turn every flag into a first message.
      const executable = await piExecutable(signal);
      signal?.throwIfAborted();
      // Let core and the child Pi establish their own identities. Keep ordinary exports, including Pi configuration.
      for (const key of [
        "HC_TERMINAL_ID",
        "HC_TERMINAL_SOCKET",
        "HC_SCOPE",
        "HERDR_ENV",
        "HERDR_PANE_ID",
        "HERDR_TAB_ID",
        "HERDR_WORKSPACE_ID",
        "HERDR_SOCKET_PATH",
        "HERDR_STARTUP_CWD",
        "TERM",
        "COLORTERM",
        "TERM_PROGRAM",
        "TERM_PROGRAM_VERSION",
        "XTVERSION",
        "OSC7577_TOKEN",
        "PI_SESSION_ID",
        "PI_SESSION_FILE",
        "PI_PROVIDER",
        "PI_MODEL",
        "PI_REASONING_LEVEL",
        "PI_SUBAGENT_PARENT_SESSION",
        "PI_SCRATCHPAD_DIR",
      ])
        delete parentEnv[key];
      const result = await this.coreTerminal("run", {
        argv: [executable, ...piArgs],
        cwd,
        env: { ...parentEnv, ...env },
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
    signal?.throwIfAborted();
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
    const deadline = performance.now() + nativeCommandTimeoutMs;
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
  private async coreTerminal(
    method: "run" | "get" | "kill",
    params: Record<string, unknown>,
    timeout = nativeCommandTimeoutMs,
  ): Promise<CoreTerminal> {
    const operation = "Herdr core terminal." + method;
    let stdout: string;
    try {
      stdout = await this.core(
        "hc",
        ["connect"],
        JSON.stringify({ jsonrpc: "2.0", id: 1, method: "terminal." + method, params }) + "\n",
        timeout,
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
  private matchesTerminal(result: CoreTerminal, resource: OwnedResource, taskId: string): boolean {
    return result.address === resource.id && result.labels?.["shepard.task"] === taskId;
  }
  private async ownedTerminalState(resource: OwnedResource, taskId: string, timeout?: number) {
    if (!localAddress(resource.id)) throw new Error("invalid local terminal address");
    const current = await this.coreTerminal("get", { terminal: resource.id }, timeout);
    if (!this.matchesTerminal(current, resource, taskId)) throw new Error("task label or terminal address mismatch");
    const state = terminalState(current);
    if (!state) throw new Error("malformed terminal state");
    return state;
  }
  private async paneCommand(args: ["pane", "process-info" | "close", ...string[]], options?: { timeout: number }) {
    try {
      return await this.command(args, options);
    } catch (error) {
      // execFile's default timeout terminates the helper with SIGTERM but its message only says "Command failed".
      const native = error as { killed?: unknown; signal?: unknown; code?: unknown } | undefined;
      if (native?.killed === true && native.signal === "SIGTERM" && native.code === null)
        throw new Error(`Herdr pane ${args[1]} command timed out`, { cause: error });
      throw error;
    }
  }
  private async paneAtShell(id: string, timeout: number): Promise<boolean> {
    // Herdr on Windows synthesizes a foreground group and can select the shell over a non-agent job.
    if (process.platform === "win32")
      throw new Error("Herdr does not report a native pane foreground group on Windows");
    const reply = (await this.paneCommand(["pane", "process-info", "--pane", id], { timeout })) as
      { error?: unknown; result?: { type?: unknown; process_info?: PaneProcessInfo } } | undefined;
    const info = reply?.result?.process_info;
    if (reply?.error !== undefined || reply?.result?.type !== "pane_process_info" || !info)
      throw new Error("Missing Herdr pane process information");
    if (info.pane_id !== id) throw new Error("Herdr pane identity mismatch");
    const { shell_pid: shell, foreground_process_group_id: group, foreground_processes: processes } = info;
    if (
      !validPid(shell) ||
      !validPid(group) ||
      !Array.isArray(processes) ||
      !processes.length ||
      !processes.every((entry) => validPid(entry?.pid))
    )
      throw new Error("Incomplete Herdr shell or foreground process evidence");
    return group === shell && processes.length === 1 && processes[0].pid === shell;
  }
  async probeShutdown(resource: OwnedResource, taskId: string, timeout: number): Promise<boolean> {
    return resource.kind === "terminal"
      ? (await this.ownedTerminalState(resource, taskId, timeout)) === "finished"
      : this.paneAtShell(resource.id, timeout);
  }
  async close(resource: OwnedResource, taskId: string): Promise<void> {
    if (resource.kind === "pane") {
      await this.paneCommand(["pane", "close", resource.id]);
      return;
    }
    try {
      if ((await this.ownedTerminalState(resource, taskId)) === "finished") return;
    } catch (error) {
      throw new Error("Herdr core terminal ownership unconfirmed for " + resource.id + ": " + errorText(error));
    }
    const result = await this.coreTerminal("kill", { terminal: resource.id });
    const state = terminalState(result);
    if (!this.matchesTerminal(result, resource, taskId) || state !== "finished")
      throw new Error(
        "Herdr core terminal closure unconfirmed for " + resource.id + (state ? "" : ": malformed terminal state"),
      );
  }
}
