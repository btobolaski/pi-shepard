# pi-shepard

Operator-configured interactive Pi children in Herdr and trusted installed workflows.

## Install

Requires Node 22.19+, Pi with native tool selection/exclusion, Herdr, and the operator's pi-permission-system fork with
documented `interactive-delegation-v1` support in **both** parent and child. The public npm package's version is not
evidence of that capability. Provide that fork's public `@gotgenes/pi-permission-system` consumer module as a peer in
Shepard's module resolution, and load its extension through Pi's normal configuration. Shepard does not install,
upgrade, or edit the permission package. Run the parent Pi inside a Herdr-managed pane with `HERDR_ENV=1` and nonempty
`HERDR_PANE_ID` and `HERDR_WORKSPACE_ID`. If these prerequisites are not met, an admitted child fails before bridge
setup with a diagnostic listing the required environment variables. Herdr must support
`tab create --workspace <id> --cwd <path> --env <KEY=VALUE> --no-focus` (with repeatable `--env`) and return
`result.root_pane.pane_id` as a string; this interface was observed in Herdr 0.9.5. Tab creation failures do not fall
back to another workspace or to pane splits.

```sh
pnpm install --frozen-lockfile
pi -e .
# Or install this checkout through Pi:
pi install /path/to/pi-shepard
```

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
`tools` is an array of native Pi selection entries.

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

## Interactive startup and native semantics

Each direct or workflow child launches in the root pane of its own new Herdr tab in the workspace captured at parent Pi
startup, even while another workspace is visible. Shepard does not track manual parent-tab moves. Launch uses the
parent's cwd, explicit identifiers, and `--no-focus`: it preserves the visible workspace and focused tab without
splitting existing panes. Switch among native tabs to inspect ongoing activity and conversation/tool output, including
when no approval is pending. For permission decisions, switch to the tab hosting the native approval interface;
pi-permission-system owns routing and decisions. The child starts normal interactive Pi with `--session-id`, the
configured model/instructions, native `--tools`, and this extension. The assignment is **not** a command-line prompt. It
is submitted through the child's `pi.sendUserMessage()` only after its own session, bridge, native configuration, and
permission integration initialize and the required delegation acknowledgement arrives.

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

Startup errors report known owned pane/session references through `shepard_inspect` or diagnostics, including partial
Herdr startup, permission initialization failure, unavailable/mismatched models, and broken communication. Tab creation
and pane close each retain their own 35-second command bound. Agent start attempts immediately and retries only an
ordinary native code-1 exit whose complete stderr JSON reports `error.code: agent_pane_busy`: a rejected pre-launch
attempt, not an accepted or ambiguous handoff. Retries reuse the owned pane and unchanged launch configuration, paced at
100 ms (capped by the remaining budget). All start attempts and delays share one monotonic 35-second budget; each
command receives only its remaining positive timeout. Other failures, including timeouts, are not retried. Budget
exhaustion reports the last native busy cause and retains known pane/session references for inspection and explicit
pane-scoped close.

Cancellation or parent retirement releases pending retry delays and prevents another start attempt, including the first
attempt after late pane acquisition. A command already handed off is still owned and joined under its remaining timeout;
cancellation does not promise to abort that command, terminate Pi, or automatically close the pane. Expected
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
directories and launch identity provide cooperative routing, not OS isolation or a durable mailbox. Caller-wait
cancellation does not cancel remote execution: the library retains its call until reply, timeout or closure. Native
model abort is a separate operation. Retiring a validated binding, including explicit close, reports disconnected
independently of task outcome or pane/process lifetime. Inspect uncertain state rather than resubmitting work.

The parent Runtime directly owns launch work, socket/RPC, listener/temp directory and acquired pane references; there is
no separate lifecycle/protocol forwarding owner. Ownership is independent of publication. Teardown joins pending native
acquisition/commands and the actual IPC cleanup attempt, not unobserved model or process termination. Failed disposal is
not retried automatically, and all observed cleanup failures remain visible with their causes. Completion releases
admission without destroying that owner or the retained interactive session. Failure before pane acquisition attempts to
release the private endpoint/temp directory. A secondary cleanup failure is reported as
`Shepard endpoint cleanup failed: ...` without replacing the causal startup error. Unexpected failures of already-owned
native startup operations remain diagnostic with known references after a terminal outcome, without replacing that
outcome; expected cancellation remains cancellation. Diagnostic conversion cannot bypass owned cleanup or descendant
cancellation. Shepard does not automatically close acquired panes or delete native history. Explicit close remains
pane-scoped: it sends `pane close` only for the owned pane, not `tab close`. Closing a root pane may remove its tab
natively; Shepard neither cleans up empty tabs nor closes other panes an operator added to the tab. Recovered pane close
owns and joins only the actual close operation, without creating a launch/listener/readiness owner.

Private instruction snapshots are separate launch/session artifacts, passed through `--append-system-prompt`, not inline
instructions or a journal. They live beside the native parent session file in its filename-stem directory (normally
`~/.pi/agent/sessions/<workspace>/<parent-file-stem>/`), with one `<taskId>.md` per child. A file-less parent uses its
existing native session ID under `~/.pi/agent/sessions/`. New snapshot directories and files use owner-only creation
modes (0700 and 0600). IPC teardown, parent shutdown and reload do not delete launched snapshots;
operator/session-artifact cleanup owns them. Consumed in-memory launch inputs are released.

## Parent tools

Each is a separate native Pi tool with only these inputs:

| Tool                | Input                           | Result                                         |
| ------------------- | ------------------------------- | ---------------------------------------------- |
| `shepard_catalog`   | `{}`                            | `{agents, workflows, diagnostics}`             |
| `shepard_start`     | `{agent, prompt}`               | `{taskId}` (accepted, not completed)           |
| `shepard_workflow`  | `{name, args}`                  | `{taskId}` (input validated before invocation) |
| `shepard_list`      | `{}`                            | `{tasks: TaskSummary[]}`                       |
| `shepard_inspect`   | `{taskId}`                      | `TaskDetail`                                   |
| `shepard_wait`      | `{taskIds, timeoutMs}`          | `{reason, tasks: TaskDetail[]}`                |
| `shepard_send`      | `{taskId, message}`             | `{taskId, submitted: true}`                    |
| `shepard_reply`     | `{taskId, questionId, message}` | `{taskId, questionId, replied: true}`          |
| `shepard_interrupt` | `{taskId}`                      | Current `TaskDetail`                           |
| `shepard_stop`      | `{taskId}`                      | Current `TaskDetail`                           |
| `shepard_close`     | `{taskId}`                      | Current `TaskDetail`                           |

`taskIds` must be nonempty and `timeoutMs` an integer from **1 through 2,147,483,647 milliseconds**, inclusive. Larger
values fail before a timer is created; they are never clamped. Wait returns on a selected terminal task or pending
question (including a workflow child's question), or timeout. Its result includes the selected workflows' children that
are referenced on the current branch. Timeout and parent-turn cancellation do not stop assignments. Progress is queued
natively for the next parent turn; questions and terminal outcomes use native follow-up queuing with
`triggerTurn: true`. Notifications are best-effort.

Task summaries contain `taskId`, `kind`, `parentSessionId`, `status`, and `activity`; child summaries include
`connection` and workflow-child `parentTaskId`; stopped records include `cause`. Details add `children`, `questions`,
and `progress` arrays. Child identity includes `agent`, `model`, `cwd`, `sessionId`, and known `sessionFile`, `paneId`,
`paneOpen`. Completed children contain `response`; completed workflows contain JSON `result`; failures contain `error`.

Statuses are `queued`, `starting`, `running`, `completed`, `failed`, `stopped`. Activity is independently `working`,
`idle`, `waiting_for_parent`, `waiting_for_permission`, or `unknown`. Connection is independently `connected`,
`disconnected`, or `unknown`. The first terminal outcome is immutable. Idleness, assistant text, process exit,
settlement, and pane closure never imply success.

Interrupt and close apply only to child tasks; workflow tasks support stop, not interrupt or close. Past initialization,
interrupt requests native abort on a retained child regardless of assignment status and retains the pane. Queued or
pre-dispatch children are cancelled synchronously without a native abort request. Stop cancels queued work and requests
cancellation of unfinished assignments and their pending questions, without closing completed panes. Question
cancellation is shared across stop, interrupt, close and affected workflow descendants, including early startup. Local
cancellation precedes native abort confirmation or joining startup/close work; child notification is best-effort. Stale
replies fail, and delayed registration during pending control cannot create another pending question. Observed local
cancellation does not prove remote delivery. Causes are `interrupt`, `stop`, `close`, `coordinator_lost`. Unconfirmed
native abort retains `pendingControl`, unknown activity and a diagnostic even if the assignment has completed or failed;
task outcome does not confirm cancellation. An unfinished assignment remains unfinished, not stopped. Neither an
`abort()` return nor an idle snapshot confirms cancellation. Shepard observes native aborted settlement and
manual-compaction cancellation separately; manual compaction does not emit `agent_settled`. A non-aborted
manual-compaction failure fails an unfinished assignment with its native diagnostic; an existing terminal outcome stays
unchanged. Closing a known owned pane relinquishes admission but warns that process termination is not independently
confirmed. Close relinquishes the assignment before the native pane request; a failed request does not revive it. A live
or recovered pane-less queued/starting assignment can also be relinquished without claiming pane closure or process
termination. Late acquisition remains owned and is reported without changing the first outcome. After retirement during
acquisition, Shepard claims the returned pane but hands off no further startup command, including agent start.
Cancellation of already-handed-off commands is not promised. A pane unknown when close was requested is not
automatically closed. A later explicit close of the now-known pane still owns and joins its actual native close, even
while the earlier pane-less request waits for acquisition. No control deletes native history. Idle, blocked, and
disconnected unfinished children retain admission slots; terminal assignments release them even when their panes stay
open. Hidden unfinished work still occupies its slot, and hidden queued or pre-dispatch work does not dispatch into the
selected branch. List and pre-turn reminders omit hidden tasks. Inspect, send, reply, wait and public control require
current-branch references. Hidden references fail with `Shepard task is absent from the current branch` before a new
public control request begins. Internal workflow cancellation and cleanup still reach hidden owned work. Operations
started while visible remain owned after navigation, although returning their branch-scoped detail can then fail with
that error. Completion cannot be acknowledged on a branch without its required outcome record.

## Child tools and retained sessions

Children have these three tools, not the parent interface:

- `shepard_progress({message})` → `{taskId, postTask}`; the parent records `{taskId, message, postTask}`.
- `shepard_ask({question})` → `{taskId, questionId, reply, postTask}` after an exact reply; the parent sees the question
  record while the call blocks. Cancellation or endpoint loss fails the call rather than fabricating a reply.
- `shepard_complete({response})` → `{taskId, status: "completed"}` only after the parent records acceptance.

Identity comes from the launch binding, never a caller destination. Permission requests are not Shepard questions. Human
question waiting is domain state, separate from short registration/reply/cancel RPC calls. Observed cancellation or
connection loss releases that wait; a cancelled registration caller does not cancel the library-owned RPC, and exact
question cancellation follows a late successful registration without reopening answered or cancelled records. Accepted
completion asks Pi for `terminate: true`; native mixed-tool-batch semantics still apply. The recorded outcome, not turn
suppression, defines completion. Human follow-up uses the same retained native TUI. Subsequent progress and questions
have `postTask: true`; they do not replace the result or reopen a workflow. Explicit close is separate.

## Trusted workflows

A module exports text `description`, Draft-07 `inputSchema` and `outputSchema`, and a default `(ctx, args)` function.
[`single`](examples/workflows/single/workflow.mjs) and [`parallel`](examples/workflows/parallel/workflow.mjs) are
complete examples using the installed reviewer. Install/adapt
[`examples/agents/reviewer.json`](examples/agents/reviewer.json) as `~/.pi/agent/shepard/agents/reviewer.json` along
with the workflows. Install the examples explicitly; Shepard never copies over operator files.

`ctx.signal` reports cooperative cancellation. `ctx.run(key, {agent, prompt})` uses the same configured child path as a
direct launch, returning a promise for `{taskId, status, cause?, response?, error?}` at the child's terminal outcome.
Keys must be nonempty and unique within the invocation. Only completed child outcomes carry text `response`. Workflows
parse/transform that text themselves; child completion does not validate a workflow result. Failure before child task
creation rejects `ctx.run` without fabricating an outcome. Catching or ignoring that rejected promise does not
independently fail a valid workflow; an uncaught execution-function rejection still does.

Both input and output contracts validate JSON's own members: inherited values neither satisfy required fields nor
spuriously violate optional-field constraints.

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
native work; known late pane/session references remain in diagnostics, not another branch or a recovery store.

Actual cold reconstruction uses only validated Shepard records on the active branch, not abandoned alternatives. Live
facts may exceed an older branch's persisted history; navigation does not synchronize or backfill them. The next model
turn receives a compact reference reminder, so compaction does not hide delegation. Large tool results use native
truncation and retain full values in native tool-result details / structuredContent. Task-bearing results also point to
the complete parent-session custom records; catalog and other non-task values are not stored in those task records.
Notifications retain exact task/question routing outside payload truncation. Reminders retain a task count and
inspection reference outside their bounded task list.

A parent reload/restart does not relaunch children or resurrect workflow code. Recorded results and locations remain
inspectable; missing connections report disconnected/unknown, not success or proof of process exit. After startup, a
parent endpoint server error records disconnected/unknown with a diagnostic, not a child exit or terminal outcome. Lost
workflow coordinators become stopped with `coordinator_lost`, independently of their children's uncertain state. Current
live connections are required for guidance, replies and abort confirmation. A child extension reload can rebind to its
still live parent endpoint without replay. Parent endpoint loss requires inspection, not automatic recovery. Replay
validates Shepard record kinds, statuses, required identity, paired pane fields and JSON-compatible workflow results.
Malformed records fail with a labeled initialization cause; validation does not cover Pi's storage format or other
extensions' data. If parent initialization fails, dependent tools include that attempt's original cause; a new attempt
supersedes it. Pi still receives the initialization rejection. Invalid native history may fail startup; records are not
silently skipped, repaired or salvaged.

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

OpenSpec task 5.2 is one operator-assisted integration smoke pass, not a recurring acceptance campaign. It covers one
configured interactive child, one human permission request, guidance/question/reply, explicit completion and retained
TUI. Automated checks are the default for later changes. The recorded two-workspace smoke for
`subagents-in-parent-workspace` applies only to that change. Implementation review does not constitute whole-change
release acceptance.
