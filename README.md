# pi-shepard

Operator-configured interactive Pi children in Herdr and trusted installed workflows.

## Install

Requires Node 22.19+, either Herdr host below, and Pi with native tool selection/exclusion, the `--name` startup flag,
and the `prepareArguments` tool hook that runs before schema validation. It also requires the operator's
pi-permission-system fork with documented `interactive-delegation-v1` support in **both** parent and child. The public
npm package's version is not evidence of that capability. Provide that fork's public `@gotgenes/pi-permission-system`
consumer module as a peer in Shepard's module resolution, and load its extension through Pi's normal configuration.
Shepard does not install, upgrade, or edit the permission package.

- **Herdr core (with or without Desktop):** Run the parent Pi inside a terminal started by core, which sets
  `HC_TERMINAL_ID`. A nonempty value selects local core even if TUI markers are present. Requires `hc` and `pi` on the
  parent's PATH, with the Pi path usable by core. Shepard uses `hc connect` with `terminal.run` for startup and
  `terminal.get` / `terminal.kill` for close (hc 0.1.20). Desktop and the TUI CLI are not required. Shepard supports
  local core terminals only. Start Pi in the development environment you want its children to use. At launch, Shepard
  sends the parent Pi's current exports as overrides for direct and workflow children. These override core defaults,
  including with empty values, and preserve `PATH` order. Core-only values can remain. Core can adjust the result after
  merging, for example by setting `PWD` from the requested working directory. Shepard omits the parent's Herdr terminal
  and pane context, core-managed terminal identity and resume values, and Pi session, scratchpad and active model
  metadata. Ordinary Pi configuration still passes through, and Shepard sets the child's own binding and
  required-permission marker.
- **Herdr TUI:** Otherwise, the parent needs `HERDR_ENV=1` and nonempty `HERDR_PANE_ID` and `HERDR_WORKSPACE_ID`. The
  `herdr` CLI must support `tab create --workspace <id> --cwd <path> --env <KEY=VALUE> --no-focus` (repeatable `--env`)
  and return `result.root_pane.pane_id` as a string, as observed in Herdr 0.9.5. Automatic cleanup also needs
  `herdr pane process-info --pane <id>` with native foreground process evidence. Core is not required. Shepard does not
  add parent exports to TUI commands; it still supplies only the child's binding and required-permission marker as
  explicit environment overrides.

Catalog access needs neither host. Missing parent identity fails at admission before bridge setup. Native failures never
fall back to another host, workspace or pane layout.

```sh
pnpm install --frozen-lockfile
pi -e .
# Or install this checkout through Pi:
pi install /path/to/pi-shepard
```

Install the package for both [pi-shepard-parent](skills/pi-shepard-parent/SKILL.md) and
[pi-shepard-child](skills/pi-shepard-child/SKILL.md); a parent's `pi -e .` alone does not load skills in its children.

Pi loads `src/index.ts` from the package manifest; no compiled copy is required. For a local checkout, an operator can
provide the already-installed fork without fetching or copying its code:

```sh
mkdir -p node_modules/@gotgenes
# Use an absolute path to the fork package; do not replace an existing peer installation.
ln -s /path/to/fork/packages/pi-permission-system node_modules/@gotgenes/pi-permission-system
```

Keep the permission extension installed in Pi itself as well. Both processes must use the same host, user, Pi agent
directory, and compatible fork. Installing this peer alone does not load its extension or grant permissions.

## Operator configuration

Install agents at `~/.pi/agent/shepard/agents/<name>.json`. [reviewer.json](examples/agents/reviewer.json) is an
example; choose an available `provider/id` model with configured credentials. Required fields are `name`, `description`,
`model`, `tools`, and `instructions`. Names must be kebab-case and match their filename. Text fields must be strings;
`tools` is an array of native Pi selection entries. The optional `disabledExtensions` field accepts an array of nonblank
strings. An invalid value is reported with the agent file path and field name.

To use `shepard_ask` instead of the ask-user extension in the reviewer, add this field to the installed reviewer JSON:

```json
{ "disabledExtensions": ["btobolaski/pi-ask-user"] }
```

A nonempty list selects which extension factories run in that agent's direct and workflow children. It does not change
the parent, edit shared settings, or override native tool selection. Selectors match an exact package source (all its
extension entries), an absolute entry path, a `builtin:<name>` ID, or a GitHub `owner/repo` across Git transports and
pins, including GitHub’s SSH endpoint at `ssh.github.com:443`. If Pi deduplicates two paths to the same file, its
inventory may no longer associate that entry with the package source you named. Use the entry’s absolute path instead.

Shepard trims leading and trailing whitespace from every selector, including absolute paths. If both `"/ext/entry.ts"`
and `"/ext/entry.ts "` are in Pi’s inventory, the selector `"/ext/entry.ts "` excludes the unpadded file. The file with
the trailing space can remain loaded without an unmatched warning. To exclude it, use a safe alias present in Pi’s
inventory or its exact package source if Pi retained that association.

An unmatched selector produces a nonfatal diagnostic in the parent (shown as an error notification), even if all
selectors miss. A match on Shepard’s required protocol entry also produces a diagnostic: the child retains that entry
once but still excludes matching optional siblings. Both notices identify the agent and the zero-based
`disabledExtensions` index instead of printing a potentially private source. Shepard does not restore an excluded
permission provider; no assignment is sent without exact-session readiness.

The snapshot uses enabled **user** extensions and built-ins, ignoring project-only factories and project overrides. For
example, user-enabled `builtin:mcp` remains eligible even if a trusted project disables it. Remove the field or set it
to `[]` to return to native discovery, which honors that project override. Start a new child to pick up a changed
selection. `/reload` reuses the original `-e` arguments, not copies of the files: replacing a file at a selected path
can change which factory Pi loads. This is not a package or skill filter: Pi may still resolve or install packages and
discover their other resources. A settings or resolution error during the **parent’s snapshot lookup** stops launch.
Shepard reports the failure category and recognized file error codes, not raw resolver text that could contain private
package URLs. After launch, the child’s Pi handles its own diagnostics; a project settings warning, for example, need
not stop the child. If Pi skips an unavailable source offline and returns an inventory, Shepard uses it as-is. While Pi
is performing a synchronous npm lookup, the parent can become unresponsive.

A snapshot requires the SDK's built-in registry and path normalizer. Shepard matches files by identity and passes Pi a
concrete path: the canonical spelling or a discovered alias that Pi can load unchanged. If neither is usable, launch
stops. When Pi returns a directory as one extension, Shepard uses Pi’s Jiti resolver to find the concrete entry file
without loading it in the parent. It never passes a directory to `-e`. The SDK Git parser is required only when
comparing a GitHub selector with a Git source.

For snapshot mode, verify the SDK is from the same Pi distribution as **the selected host's** executable: `pi` on PATH
for core, or the Pi used by Herdr TUI's `--kind pi`. You need not install or check the other host.

Optional `~/.pi/agent/shepard/settings.json`:

```json
{ "maxConcurrentChildren": 8 }
```

The positive integer limit defaults to 8 when absent and is shared by direct and workflow child assignments within each
parent session. An explicit null, zero, negative, fractional, or nonnumeric value is an error with the settings path and
`maxConcurrentChildren` diagnostic; it is not treated as the default or unlimited. Catalog listing does not read these
settings; launches refresh and validate them. Unrelated files and old installation directories are ignored, never
migrated or overwritten.

Workflows live at `~/.pi/agent/shepard/workflows/<kebab-case-name>/workflow.mjs`. Non-kebab-case directory names are
silently ignored. Their description and Draft-07 input/output schemas are discoverable in the catalog. Only local schema
references are supported; asynchronous schemas and all `format` constraints are rejected at definition loading (no
formats are implemented). Modules use normal Node resolution and module caching. Restart Pi to reload edited workflow
code. Agent JSON definitions are re-read on each invocation; edits need no restart. Named invocations load only the
selected validated definition; catalog enumeration still initializes all discovered workflow modules as trusted Node
code. Symlink-installed agent files and workflow directories are included whenever named lookup accepts them, using the
same validation and native loading behavior.

## Trust boundary

Installed agents, workflows, extensions, and allowed general-purpose execution tools are trusted host capabilities.
Native tool configuration and JSON schemas are **not OS isolation**. Workflows have full host-process authority, not a
JavaScript sandbox. Model-facing calls cannot install code, override agent policy, or decide permissions.
pi-permission-system owns human approvals and their lifecycle.

For core launches, review what you export before starting Pi. Core and its children receive exported credentials, and
child extensions and tools can read them. Core persists the overrides, including credentials, in its private terminal
state. Shepard does not put the overrides in command arguments, task history, inspection output, or launch diagnostics.

## Interactive startup and native semantics

Direct and workflow children use the same launcher. In core, each child is an interactive native sub-agent of its parent
terminal. Shepard issues no Desktop tab, peek, split, or focus commands. Herdr documents grouping by parent in Desktop's
default agents view; these checks do not verify that rendering. In the TUI only, each child gets the root pane of a new
no-focus tab in the parent's captured workspace, even when another workspace is visible. Shepard does not track manual
parent-tab moves. Use the native child view or tab to inspect activity and interact with Pi; pi-permission-system owns
permission routing and decisions. Both launchers use the parent's cwd and start normal interactive Pi with
`--session-id`, `--name`, the configured model/instructions, native `--tools`, and this extension. A nonempty
`disabledExtensions` list adds `--no-extensions` and passes the retained entries with repeated `-e` flags. The
assignment is **not** a command-line prompt. It is submitted through the child's `pi.sendUserMessage()` only after its
own session, bridge, native configuration, and permission integration initialize and the required delegation
acknowledgement arrives.

`--name` sets the initial Pi session name, which Pi uses in its interactive title. Shepard does not reapply the name on
reload or rename Herdr resources. The stock herdr-app 0.1.21 sidebar uses the core terminal name or program label for
nested helpers, not the Pi title. These rows can still say `Pi`.

`running` records that API handoff, not confirmation of native acceptance, queuing, or execution. Likewise,
`shepard_send` returning `submitted: true` means only guidance was handed to Pi's API. Native preflight can remain
unobservable; Shepard reports unknown activity rather than manufacturing an acknowledgement or retrying input.

The launcher sets `PI_PERMISSION_DELEGATION_REQUIRED=1` before extension factories run. The installed fork's
`node_modules/@gotgenes/pi-permission-system/docs/subagent-integration.md` is authoritative for the version loaded
([online copy](https://github.com/btobolaski/pi-packages/blob/shepard-poc/packages/pi-permission-system/docs/subagent-integration.md)).
The consumer uses exact-session `getPermissionsService`, `connectDelegation` with assigned identity, and
`subscribeDelegatedWaits`. `permissions:ready` announces service publication, not delegated readiness. Initialization
does not await a later extension's lifecycle handler. On reload the consumer discards its service/listeners and rebinds;
it never replays an assignment. The dependency owns service discovery, pre-readiness blocking before hooks,
authorization, approvals, request timeouts, grants, and teardown.

Pi owns native tool selection and normal reload behavior. Shepard leaves selection unchanged during initialization and
reload; it neither hides tools nor saves/restores a loadout. Explicit lists and pure `+name`/`-name` lists retain Pi's
meaning; Shepard appends its three protocol tools (`+name` for modifier lists, bare names otherwise). Mixed forms remain
invalid under native Pi. An empty application list declares only the protocol tools. Pi still owns MCP exposure,
unknown-tool diagnostics, nested calls, and later tool activation; this is not a custom authorization layer. Native
invalid selection errors are not replaced with Shepard policy. Allowed general-purpose execution retains its normal host
powers.

Startup errors report known owned resource/session references through `shepard_inspect` or diagnostics, including
partial Herdr startup, permission initialization failure, unavailable/mismatched models, and broken communication. Core
uses one 35-second-bounded `terminal.run` without wait or parent notification. An absolute Pi path bypasses a template
named `pi`, so startup flags remain process arguments. Pending or finished launches fail startup. Malformed replies do
not confirm startup or closure, and unconfirmed launches are not retried. TUI tab creation and pane close each keep
their own 35-second command bound. Tab-create errors report a failure category, not the command line or binding. TUI
agent start attempts immediately and retries only an ordinary native code-1 exit whose complete stderr JSON reports
`error.code: agent_pane_busy`: a rejected pre-launch attempt, not an accepted or ambiguous handoff. Retries reuse the
owned pane and unchanged launch configuration, paced at 100 ms (capped by the remaining budget). All start attempts and
delays share one monotonic 35-second budget; each command receives only its remaining positive timeout. Other failures,
including timeouts, are not retried. Budget exhaustion reports the last native busy cause and retains known pane/session
references for inspection and explicit pane-scoped close.

Cancellation or parent retirement releases pending retry delays and prevents another start attempt, including the first
attempt after late pane acquisition. A command already handed off is still owned and joined under its remaining timeout;
cancellation does not promise to abort that command, terminate Pi, or automatically close a resource. Expected
cancellation preserves its original reason and the first terminal outcome; concurrent non-busy native failures remain
diagnostic.

After startup commands succeed, a separate 30-second wait covers bridge/session/permission readiness on the current
validated binding. An early acknowledgement counts only while that binding remains current and ready. Provider-reported
initializing/unavailable state invalidates earlier readiness even on the same open connection; startup awaits current
readiness, an actual initialization failure or readiness expiry. This is not a whole-launch deadline or an
atomic-readiness guarantee. Assignments, message handoffs, and task outcomes are never replayed by the startup retry
policy. There is no alternate execution mode, unrestricted-agent fallback, or model substitution. Later live
initialization failures also reach the task/diagnostic owner, without replacing a terminal outcome; child-tool errors
retain the current cause. Retired initialization cancellation is not reported as a new failure. Children refuse
identity-changing native switches/forks with an explanation from extension load. Ordinary interaction and same-session
reload or resume of the current session file remain available. Resume shutdown is not reported as exit; genuine native
cancellation observations still apply.

The local bridge uses `birpc` for duplex calls, correlation, its default 60-second RPC deadline and pending-call
closure, and `split2` for line assembly. This ordinary deadline also bounds abort and shutdown-report calls; human
question waiting is separate. A validated same-launch reload connection replaces the binding without waiting for the old
socket's close callback and locally cancels its pending questions, retaining their history. The replacement must report
its own readiness; late old-channel callbacks do not cancel replacement questions. An unidentified candidate cannot
evict the current binding; candidates remain replaceable without a separate handshake timer. The unfinished decoded tail
is bounded separately from the completed UTF-8 record's byte bound, checked before JSON parsing. Malformed JSON and
oversized input close the connection; invalid application payloads return readable errors. Owner-only temporary
directories and launch identity provide cooperative routing, not OS isolation or a durable mailbox. If the full socket
pathname under the parent’s temporary directory would exceed 103 bytes, Shepard creates that socket’s private directory
under `/tmp` instead, without changing `TMPDIR`. The parent must be able to write there and the child must see the same
`/tmp`; if allocation fails, child startup fails. Caller-wait cancellation does not cancel remote execution: the library
retains its call until reply, timeout or closure. Native model abort is a separate operation. Retiring a validated
binding, including explicit close, reports disconnected independently of task outcome or resource/process lifetime.
Inspect uncertain state rather than resubmitting work.

The parent Runtime directly owns launch work, socket/RPC, listener/temp directory and acquired resource references;
there is no separate lifecycle/protocol forwarding owner. Ownership is independent of publication. Teardown joins
pending native acquisition/commands and the actual IPC cleanup attempt, not unobserved model or process termination.
Failed disposal is not retried automatically, and all observed cleanup failures remain visible with their causes.
Completion releases admission without waiting for native closure. Startup failure without an open recorded resource
attempts to release the private endpoint and temporary directory. Shepard reports cleanup failures with the task ID
without replacing the causal startup error. Unexpected failures of already-owned native startup operations remain
diagnostic with known references after a terminal outcome, without replacing that outcome; expected cancellation remains
cancellation. Diagnostic conversion cannot bypass owned cleanup or descendant cancellation.

Automatic workflow cleanup asks the bound Pi session to shut down normally. Pi can finish its current turn and receive
pending bridge replies. The shutdown request, Pi's quit hook, and bridge disconnect are not proof that Pi exited. Each
child has one 35-second observation budget for the quit indication, command capacity, probes and retry delays. Shepard
checks promptly after quit when capacity is available, then increases the delay between checks. Up to two automatic
native commands per parent can run at once across all its workflows, including pane closes. This limit does not use
assignment slots, delay results or block explicit controls.

- **Core:** `hc connect` checks `terminal.get` for the expected address and `shepard.task` label. A verified `finished`
  terminal counts as closed. Automatic cleanup never sends `terminal.kill`.
- **TUI:** `pane process-info` must identify the owned pane and report its shell in its own foreground group as the sole
  foreground process. With the bound child's quit indication, this is enough to issue `pane close` for that pane, but it
  cannot rule out a suspended Pi process. Windows reports a synthetic foreground group, so automatic TUI pane closure is
  unavailable there. The check and close are separate native operations, not a reservation against new operator input. A
  pane close handed off within the observation budget has the same native timeout as explicit close. Shepard never
  issues `tab close`.

Unconfirmed shutdown or closure leaves the resource recorded as open and reports an operator UI diagnostic with the
child task ID and cause, including timeouts. It does not start a model turn or replace the task outcome. If the parent
retires during closure, Shepard reports a confirmed close with a stale record or the native failure through that same
best-effort UI path, without writing to the retired session. Shepard releases the private endpoint after confirmed
shutdown. If pane close fails, Shepard does not disconnect a replacement binding that connected during the close. To
recover, inspect the child, finish or quit it in Herdr if needed, or use `shepard_close` deliberately. Explicit close
can close the owned TUI pane without the foreground check or kill an owned live core terminal after verifying its task
label. Closing a root pane may remove its tab natively; Shepard does not close other panes in the tab. Recovered close
runs only the native close operation without creating a launch, listener, or readiness owner. Neither path deletes
native session history or instruction snapshots.

Private instruction snapshots are separate launch/session artifacts, passed through `--append-system-prompt`, not inline
instructions or a journal. They live beside the native parent session file in its filename-stem directory (normally
`~/.pi/agent/sessions/<workspace>/<parent-file-stem>/`), with one `<taskId>.md` per child. A file-less parent uses its
existing native session ID under `~/.pi/agent/sessions/`. New snapshot directories and files use owner-only creation
modes (0700 and 0600). IPC teardown, parent shutdown and reload do not delete launched snapshots;
operator/session-artifact cleanup owns them. Consumed in-memory launch inputs are released.

## Parent tools

Each is a separate native Pi tool with only these inputs:

| Tool                | Input                           | Result                                            |
| ------------------- | ------------------------------- | ------------------------------------------------- |
| `shepard_catalog`   | `{}`                            | `{agents, workflows, diagnostics}`                |
| `shepard_start`     | `{agent, name, prompt}`         | `{taskId, initialName}` (accepted, not completed) |
| `shepard_workflow`  | `{name, args}`                  | `{taskId}` (input validated before invocation)    |
| `shepard_list`      | `{}`                            | `{tasks: TaskSummary[]}`                          |
| `shepard_inspect`   | `{taskId}`                      | `TaskDetail`                                      |
| `shepard_wait`      | `{taskIds, timeoutMs}`          | `{reason, tasks: TaskDetail[]}`                   |
| `shepard_send`      | `{taskId, message}`             | `{taskId, submitted: true}`                       |
| `shepard_reply`     | `{taskId, questionId, message}` | `{taskId, questionId, replied: true}`             |
| `shepard_interrupt` | `{taskId}`                      | Current `TaskDetail`                              |
| `shepard_stop`      | `{taskId}`                      | Current `TaskDetail`                              |
| `shepard_close`     | `{taskId}`                      | Current `TaskDetail` on success                   |

For a direct start, use a short, non-sensitive name, for example
`shepard_start({agent: "reviewer", name: "Check parser tests", prompt: "Review the new tests."})`. Names appear in
process arguments, titles, Pi session metadata and parent history. A name must be a well-formed Unicode string with no
line breaks or control characters. Shepard trims surrounding whitespace and rejects blank names or names that start with
`-` after trimming. A direct start returns the trimmed `initialName` with `taskId` even if the child queues. For ID-only
tools such as `shepard_inspect`, pass `{taskId}`, not the whole start result.

`taskIds` must be nonempty and `timeoutMs` an integer from **1 through 2,147,483,647 milliseconds**, inclusive. Larger
values fail before a timer is created; they are never clamped. Wait returns on a selected terminal task or pending
question (including a workflow child's question), or timeout. Its result includes the selected workflows' children that
are referenced on the current branch. Timeout and parent-turn cancellation do not stop assignments. Progress is queued
for the next parent turn without starting one. Blocking questions request a native follow-up immediately. Workflow step
outcomes go to the workflow and remain inspectable; they do not request separate turns.

Shepard attempts one follow-up per unread, visible direct child or workflow outcome when Pi settles the parent run. A
successful `shepard_wait` or `shepard_inspect` suppresses the notice for each terminal detail it returns before handoff.
Task lists, controls, cancelled reads and nonterminal details do not count. Outside a run Shepard hands the notice to Pi
immediately. Shepard cannot recall a notice after handoff and does not replay notices from history.

Task summaries contain `taskId`, `kind`, `parentSessionId`, `status`, and `activity`; child summaries include
`connection`, recorded `initialName`, and workflow-child `parentTaskId`; stopped records include `cause`. Details add
`children`, `questions`, and `progress` arrays. Child identity includes `agent`, `model`, `cwd`, `sessionId`, and known
`sessionFile`. A known child resource is `resource: { kind, id, open }`, with kind `"pane"` or `"terminal"`. Completed
children contain `response`; completed workflows contain JSON `result`; failures contain `error`.

Statuses are `queued`, `starting`, `running`, `completed`, `failed`, `stopped`. Activity is independently `working`,
`idle`, `waiting_for_parent`, `waiting_for_permission`, or `unknown`. Connection is independently `connected`,
`disconnected`, or `unknown`. The first terminal outcome is immutable. Idleness, assistant text, process exit,
settlement, and native closure never imply success.

Interrupt and close apply only to child tasks; workflow tasks support stop, not interrupt or close. Past initialization,
interrupt requests native abort on a retained child regardless of assignment status and retains the resource. Queued or
pre-dispatch children are cancelled synchronously without a native abort request. Stop cancels queued work and requests
cancellation of unfinished assignments and their pending questions, without closing native resources. Question
cancellation is shared across stop, interrupt, close and affected workflow descendants, including early startup. Local
cancellation precedes native abort confirmation or joining startup/close work; child notification is best-effort. Stale
replies fail, and delayed registration during pending control cannot create another pending question. Observed local
cancellation does not prove remote delivery. Causes are `interrupt`, `stop`, `close`, `coordinator_lost`. Unconfirmed
native abort retains `pendingControl`, unknown activity and a diagnostic even if the assignment has completed or failed;
task outcome does not confirm cancellation. An unfinished assignment remains unfinished, not stopped. Neither an
`abort()` return nor an idle snapshot confirms cancellation. Shepard observes native aborted settlement and
manual-compaction cancellation separately; manual compaction does not emit `agent_settled`. A non-aborted
manual-compaction failure fails an unfinished assignment with its native diagnostic; an existing terminal outcome stays
unchanged. Close relinquishes admission before attempting native closure. It returns current branch-visible `TaskDetail`
only after joined IPC cleanup succeeds and either native closure is confirmed (including an owned core terminal verified
as already finished) or a queued or starting assignment with no known resource is relinquished. Relinquishment alone
does not claim closure or termination. Unverified ownership, native close failure, unconfirmed closure, and IPC cleanup
failure fail that call with its own cause; if native close and cleanup both fail, the call reports both. A later retry
does not change an earlier caller's result. Use `shepard_inspect` for the latest state: it can show `open: false` after
a cleanup failure, or show a relinquished assignment without a resource. Repeating a confirmed close does not retry the
native operation. Neither close outcome acknowledges a Pi abort: inspection and replay retain the outstanding
`pendingControl`, unknown activity, and the abort explanation. Confirmed closure clears the previous auxiliary
diagnostic, not the pending abort. Close returns no stale detail if the parent retires or the task is no longer visible.
Late acquisition remains owned and is reported without changing the first outcome. After retirement during acquisition,
Shepard hands off no further startup command, including TUI agent start. Cancellation of already-handed-off commands is
not promised. A resource unknown when close was requested is not automatically closed. A later explicit close of the
now-known resource still owns and joins its native operation, even while the earlier request waits for acquisition. No
control deletes native history. Idle, blocked, and disconnected unfinished children retain admission slots; terminal
assignments release them even when their resources stay open. Hidden unfinished work still occupies its slot, and hidden
queued or pre-dispatch work does not dispatch into the selected branch. List and pre-turn reminders omit hidden tasks.
Inspect, send, reply, wait and public control require current-branch references. Hidden references fail with
`Shepard task is absent from the current branch` before a new public control request begins. Internal workflow
cancellation and cleanup still reach hidden owned work. Operations started while visible remain owned after navigation,
although returning their branch-scoped detail can then fail with that error. Completion cannot be acknowledged on a
branch without its required outcome record.

## Child tools and retained sessions

Children have these three tools, not the parent interface:

- `shepard_progress({message})` → `{taskId, postTask}`; the parent records `{taskId, message, postTask}`.
- `shepard_ask({question})` → `{taskId, questionId, reply, postTask}` after an exact reply; the parent sees the question
  record while the call blocks. Cancellation or endpoint loss fails the call rather than fabricating a reply.
- `shepard_complete({response})` → `{taskId, status: "completed"}` only after the parent records acceptance.

If an unfinished child would otherwise go idle normally, Shepard reminds it to call `shepard_complete` and asks Pi to
continue. It sends at most three reminders per assignment, without retrying the parent's assignment or guidance. If the
child still does not complete, it goes idle, but its task stays `running` and keeps its admission slot. The parent can
still send guidance; this does not reset the limit. Shepard skips a reminder without spending it if another handler has
already requested continuation or Pi reports pending input. That includes context-only notes, so the child can go idle
with reminders left.

Identity comes from the launch binding, never a caller destination. Permission requests are not Shepard questions. Human
question waiting is domain state, separate from short registration/reply/cancel RPC calls. Observed cancellation or
connection loss releases that wait; a cancelled registration caller does not cancel the library-owned RPC, and exact
question cancellation follows a late successful registration without reopening answered or cancelled records. Accepted
completion asks Pi for `terminate: true`; native mixed-tool-batch semantics still apply. The recorded outcome, not turn
suppression, defines completion. Human follow-up is possible while the native Pi session remains open and connected.
Subsequent progress and questions have `postTask: true`; they do not replace the result or reopen a workflow. Direct
child sessions stay open after completion. Guidance to a closed workflow child fails and does not relaunch it.

## Trusted workflows

A module exports text `description`, Draft-07 `inputSchema` and `outputSchema`, and a default `(ctx, args)` function.
After Shepard records a valid workflow result, it starts graceful cleanup of the workflow's dispatched children with
open resources. The result is available without waiting for cleanup. This includes schema-valid reports with a `FAIL`
verdict: Shepard does not interpret workflow-specific verdicts. Stopped workflows, execution errors, invalid results and
failed result recording do not start automatic cleanup.

To keep workflow sessions for live follow-up, add `export const retainChildren = true;` to the installed `workflow.mjs`.
Omission and `false` both select cleanup. A present non-boolean export fails definition loading with a diagnostic. This
is an author setting, not a caller argument. Review workflows that need follow-up and opt out before upgrading.

[`single`](examples/workflows/single/workflow.mjs) and [`parallel`](examples/workflows/parallel/workflow.mjs) are
complete examples using the installed reviewer. Install/adapt
[`examples/agents/reviewer.json`](examples/agents/reviewer.json) as `~/.pi/agent/shepard/agents/reviewer.json` along
with the workflows. Install the examples explicitly; Shepard never copies over operator files.

`ctx.signal` reports cooperative cancellation. `ctx.run(key, {agent, prompt, name?})` uses the same configured child
path as a direct launch. It reads `name` once during admission using normal JavaScript property lookup, including
inherited properties. Only a missing or `undefined` name defaults to the selected installed agent key. Keys must be
nonempty and unique within the invocation; invalid keys throw synchronously. Once Shepard reserves a key, input errors
(including exceptions from getters or property enumeration) and launch failures before child creation reject the
returned promise without creating a child or releasing the key. You can attach `.catch()` directly to that promise.

The promise resolves to `{taskId, status, cause?, response?, error?}` when the child reaches a terminal outcome;
`initialName` is in child records, not in the outcome. Only completed child outcomes carry text `response`. Workflows
parse/transform that text themselves; child completion does not validate a workflow result. Catching or ignoring an
admission rejection does not independently fail a valid workflow. Await or return required steps (or a promise that
includes them) so their rejections reach the workflow execution function. Check each required child's outcome as well: a
failed or stopped child resolves the promise with its status instead of rejecting it.

Workflow invocation arguments and results use JSON contracts that validate only own members: inherited values neither
satisfy required fields nor spuriously violate optional-field constraints.

Use ordinary promises for sequential or parallel control flow. Workflow completion requires a JSON-compatible,
schema-valid initial return and valid final captured result after settlement of admission work and every actual child,
even if the handler returns early. Later population cannot rescue an initially invalid return. Arrays with extra own
properties, including hidden or symbol keys that JSON persistence would discard, are rejected. Children admitted while
outstanding work settles are also accounted for. Step admission then closes before final capture/validation; getters and
retained callbacks cannot add more children. Settled/cancelled workflow contexts detach their launch callback from the
execution owner; late calls fail without retaining the parent's task index. Stop or parent retirement releases the
engine's local wait even if the execution promise never settles; late settlement cannot replace an accepted terminal
outcome, and releasing the wait neither preempts code nor confirms native abort. Workflow code owns child-response
validation and any bounded corrective attempts. Handler errors, invalid output, and stop cancel queued descendants and
request native abort for unfinished launched children, even when a child reference is hidden or native recording fails.
Recording failures remain diagnostic; they cannot relinquish owned work or bypass descendant control. Explicit stop of
an already-terminal workflow still reaches unfinished descendants and their current questions without changing its first
outcome. Common assignment eligibility prevents ready children from dispatching after workflow termination. Unobserved
cancellation remains pending with unknown activity. Handling a failed child and returning a valid diagnostic result is
an explicit workflow choice; the engine imposes no review policy, retries, or quality thresholds. Synchronous loops or
module side effects have ordinary host authority and cannot be forcibly preempted in-process.

## Native history and recovery limits

Versioned `shepard.task.v1` custom entries in the parent's native session record references, transitions, questions,
progress, and outcomes. Navigation changes visible references, not execution ownership: older retained references
resolve to the same live outcomes, questions, controller, resources and admission state. Cancelled navigation changes
nothing. Shepard checks Pi's actual current branch at each existing-task append, reminder/notification handoff and
pre-dispatch boundary, including asynchronous continuations and the interval before its post-tree handler runs. Hidden
work retains ownership but cannot publish or dispatch there. Already-handed-off native operations/messages cannot be
recalled or promised branch-pinned delivery. Only actual parent shutdown/reload retires the owner and joins pending
native work; known late resource/session references remain in diagnostics, not another branch or a recovery store.

Actual cold reconstruction uses only validated Shepard records on the active branch, not abandoned alternatives. Live
facts may exceed an older branch's persisted history; navigation does not synchronize or backfill them. The next model
turn receives a compact reminder with each included child's recorded `initialName` and `taskId`. Use `shepard_list` and
`shepard_inspect` to recover those pairs after compaction or restart. An operator rename in Pi does not change the
recorded name. Legacy child records have no `initialName`; Shepard does not fill it in. Names may repeat, so always use
the task ID to inspect or control a child. Large tool results use native truncation and retain full values in native
tool-result details / structuredContent. Task-bearing results also point to the complete parent-session custom records;
catalog and other non-task values are not stored in those task records. Notifications retain exact task/question routing
outside payload truncation. Reminders retain a task count and inspection reference outside their bounded task list.

A parent reload/restart does not relaunch children or resurrect workflow code. Recorded results and locations remain
inspectable; missing connections report disconnected/unknown, not success or proof of process exit. After startup, a
parent endpoint server error records disconnected/unknown with a diagnostic, not a child exit or terminal outcome. Lost
workflow coordinators become stopped with `coordinator_lost`, independently of their children's uncertain state. Current
live connections are required for guidance, replies and abort confirmation. A child extension reload can rebind to its
still live parent endpoint without replay. Parent endpoint loss requires inspection, not automatic recovery. Replay
validates Shepard record kinds, statuses, required identity, resources and JSON-compatible workflow results. The
recorded open state is not a liveness check. Only child records can contain a tagged resource. Records with either
legacy pane field are rejected. Malformed records fail with a labeled initialization cause; validation does not cover
Pi's storage format or other extensions' data. If parent initialization fails, dependent tools include that attempt's
original cause; a new attempt supersedes it. Pi still receives the initialization rejection. Invalid native history may
fail startup; records are not silently skipped, repaired or salvaged.

Acceptance of completion follows native `appendEntry()`, not an fsync check or delivery guarantee. A lost
acknowledgement fails the child's call while any recorded result remains inspectable. Do not replay to repair an
uncertain acknowledgement. Permission-owned retained records and cleanup remain the dependency's responsibility.

## Verification

```sh
pnpm test
pnpm run check
pnpm run lint
```

The configured project tools run these real test, TypeScript, and `treefmt --ci` formatting checks. `pnpm run format`
uses treefmt as the sole formatting authority, with TypeScript at 120 columns and other existing format styles retained.
Tests use controlled Herdr and documented permission boundaries, real local sockets, native Pi package loading, native
tool selection, and native branch/compaction storage without language-model calls. Deliberate assertion/type/format
failures were each observed to return nonzero and were removed.

An early isolated probe on hc 0.1.20 observed bare `pi` starting a harmless operator template's command. Using Pi's
absolute path started Pi 1.6.0 itself with its startup flags in the process arguments. Repository tests assert what
Shepard sends, not how a live core resolves templates. The broader core and Desktop smoke tests were not run; the tests
do not verify Desktop's sidebar rendering. Snapshot tests check Pi’s inventory, the emitted argv, and the SDK loader’s
membership across reload and relaunch. In the live Herdr core smoke, the retained user extension factory ran in the
child; the excluded user and project-only factories did not.

Task 5.2 of the [archived initial-version change](openspec/changes/archive/2026-11-10-initial-version/tasks.md) was one
operator-assisted integration smoke pass, not a recurring acceptance campaign. It covered one configured interactive
child, one human permission request, guidance/question/reply, explicit completion and retained TUI. Automated checks are
the default for later changes. The recorded two-workspace smoke for `subagents-in-parent-workspace` applies only to that
change. Implementation review does not constitute whole-change release acceptance.
