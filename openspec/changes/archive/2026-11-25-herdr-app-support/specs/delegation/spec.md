# Spec Delta

## ADDED Requirements

### Requirement: Detect the managed parent host

Shepard SHALL select core for a nonempty parent `HC_TERMINAL_ID`, including when TUI markers coexist. Otherwise it SHALL
require the existing TUI identity (`HERDR_ENV=1`, nonempty `HERDR_PANE_ID` and `HERDR_WORKSPACE_ID`). It SHALL NOT
select by installed binaries, current focus, or fallback after a native failure.

#### Scenario: Both identities exist

- **WHEN** the parent supplies both a core terminal ID and a complete TUI identity
- **THEN** all admitted children use core; the TUI launcher is never invoked, including if core fails

#### Scenario: No recognized parent

- **WHEN** neither identity is complete, even if both CLIs are installed
- **THEN** the admitted child fails before bridge allocation or native launch, with a diagnostic naming the accepted
  identities

## MODIFIED Requirements

### Requirement: Interactive background children

Each admitted direct or workflow child SHALL run interactive Pi without changing focus or splitting existing panes. In
the TUI it SHALL occupy the root pane of a new tab in its parent's workspace. In core it SHALL be a native sub-agent of
the parent terminal, without allocating a Desktop pane or tab. Parent calls SHALL return a task reference without
waiting for completion. Inspection and interaction SHALL use native Pi; Herdr owns sidebar organization.

#### Scenario: Parent continues during delegation

- **WHEN** a parent starts an installed agent with a prompt
- **THEN** it receives a task reference and can continue independent work
- **AND** the operator can inspect and interact with the child in its native Pi TUI

#### Scenario: Concurrent direct children have independent tabs

- **WHEN** a TUI parent launches multiple admitted direct children
- **THEN** every child occupies the root pane of a different new Herdr tab in the parent's workspace
- **AND** launching those children does not split the parent or any existing child pane
- **AND** launch does not switch focus to the new tabs

#### Scenario: Workflow children use the same independent placement

- **WHEN** a TUI-hosted workflow launches multiple admitted children while another direct child remains open
- **THEN** each workflow child receives its own new tab in the parent's workspace rather than sharing the parent's or
  another child's tab
- **AND** launch preserves focus and leaves existing pane layouts unchanged

#### Scenario: Launch targets each parent's workspace, not the visible workspace

- **WHEN** TUI parents in workspaces A and B launch direct or workflow children while the operator views either
  workspace
- **THEN** each child tab is created in its own parent's workspace, even when that workspace is not visible
- **AND** the visible workspace and focused tab remain unchanged
- **AND** neither launch relocates existing tabs or creates a workspace

#### Scenario: Focus changes while children wait for admission

- **WHEN** direct or workflow children are queued for a TUI parent in workspace A and the operator switches to workspace
  B before those children are admitted
- **THEN** their eventual tabs are created in workspace A
- **AND** launch does not switch the operator away from workspace B

#### Scenario: Native child activity remains inspectable during parallel execution

- **WHEN** multiple TUI-hosted direct or workflow children are active on a terminal large enough for an unsplit native
  Pi TUI, including when no permission approval is pending
- **THEN** the operator can switch among the children's tabs to inspect each child's ongoing activity and native
  conversation/tool output
- **AND** launching additional children does not reduce existing panes' available rows or require resizing or cancelling
  sibling tasks to inspect their activity

#### Scenario: Native approval interfaces remain usable during parallel execution

- **WHEN** concurrent TUI-hosted direct or workflow children require human permission decisions on a terminal large
  enough for the native approval interface in an unsplit tab
- **THEN** launching additional children does not reduce the parent or existing child panes' available rows
- **AND** the operator can switch to the tab hosting the native permission interface and interact with the decision
  controls without resizing or cancelling sibling tasks
- **AND** pi-permission-system continues to own approval routing and decisions

#### Scenario: Tab creation fails

- **WHEN** the TUI cannot create a child's separate tab in the parent's workspace
- **THEN** the task exposes the launch failure through the existing startup diagnostics
- **AND** Shepard does not fall back to splitting an existing pane or creating a tab in another workspace

#### Scenario: Workflow child resources need not close on completion

- **WHEN** a workflow child completes, whether in a TUI pane or core terminal
- **THEN** workflow coordination uses the recorded outcome and does not require its native resource to close

#### Scenario: Desktop groups child terminals under their actual parent

- **WHEN** core parents A and B launch admitted direct or workflow children, including after waiting in the queue
- **THEN** each child has its own interactive terminal parented to its launcher and appears under that parent in the
  default Desktop agents view
- **AND** Shepard neither creates nor promotes a tab, opens a peek, splits a pane, nor changes focus
- **AND** the operator can inspect the child and interact with its native Pi and permission UI through Herdr

### Requirement: Parent workspace identity is required

TUI child launch SHALL require a nonempty `HERDR_WORKSPACE_ID` from the managed parent environment. Missing workspace
identity SHALL produce an actionable startup error identifying the missing value before tab creation or agent startup.
Shepard SHALL NOT substitute the visible workspace or discover an alternative destination when this identity is absent.

#### Scenario: Missing parent workspace identity

- **WHEN** a TUI parent without a core identity has `HERDR_ENV=1` and `HERDR_PANE_ID` but no `HERDR_WORKSPACE_ID` or an
  empty value
- **THEN** an admitted direct or workflow child fails with a diagnostic identifying `HERDR_WORKSPACE_ID`, even if the
  bridge listener would also fail to start
- **AND** no child tab is created and no child agent is started

### Requirement: Task detail records

A `TaskDetail` SHALL extend `TaskSummary` with `children` (branch-visible workflow child IDs at read time), `questions`,
and `progress` arrays, empty when absent. Child fields `agent`, `model`, `cwd`, `sessionId`, and `sessionFile` SHALL be
included when known. Child detail and history SHALL represent an acquired resource only as
`resource: { kind: "pane" | "terminal", id: string, open: boolean }`. It SHALL be absent before acquisition and on
workflows. Neither host SHALL expose pane aliases. Completed children SHALL include text `response`; completed workflows
SHALL include JSON `result`. Failures SHALL include `error`. An unconfirmed control SHALL expose `pendingControl` and
its diagnostic.

#### Scenario: Inspect execution identity

- **WHEN** an initialized child is inspected
- **THEN** its detail includes the configured agent name, actual model, working directory, and known native resource and
  session references alongside its status and activity

#### Scenario: Public workflow children follow the selected branch

- **WHEN** the selected branch retains a workflow reference but only some of its child references
- **THEN** its public `children` arrays in inspect and wait contain only child references visible at read time
- **AND** filtering leaves internal descendant ownership, admission, coordination and cancellation unchanged
- **AND** it grants no direct inspection/control of absent children, changes no wait wakeup rules and promises no
  reference usability after later navigation

#### Scenario: Inspect and recover native resource identity

- **WHEN** an owned child pane or terminal is inspected after confirmed close
- **THEN** its detail retains the same resource kind and ID with `open: false`, including after replay
- **AND** the recorded open state is not a fresh observation of liveness

### Requirement: Cancellation causes and confirmation

Stopped tasks SHALL identify cause `interrupt`, `stop`, `close`, or `coordinator_lost`. Interrupt SHALL retain the owned
resource (TUI pane or core terminal); stop SHALL cancel queued work. Unobserved abort SHALL retain `pendingControl` and
`activity: unknown` and a diagnostic explaining the pending control in live and replayed detail. Neither API return,
idle, nor a successful or failed close SHALL confirm an abort. Close SHALL relinquish admission independently of native
closure. Controls SHALL preserve native history and follow the question-cancellation rules below.

#### Scenario: Cancel questions while native abort is unconfirmed

- **WHEN** an unfinished child has pending parent questions and the parent requests stop or interrupt without native
  abort confirmation
- **THEN** those parent-owned questions are cancelled without waiting for abort confirmation and stale replies fail
- **AND** native cancellation remains pending with unknown activity until observed, rather than claiming the child
  stopped or the cancellation message was delivered

#### Scenario: Cancellation is unobserved during native preflight

- **WHEN** native abort is requested while input remains in native preflight and no cancellation observation is
  available
- **THEN** the child retains `pendingControl` and unknown activity rather than reporting stopped
- **AND** an abort API return or idle observation alone does not confirm cancellation

#### Scenario: Interrupt without closing

- **WHEN** the parent interrupts an executing child and native abort is confirmed
- **THEN** its task reports stopped with cause interrupt and its owned resource remains available

#### Scenario: Close unfinished work

- **WHEN** the parent explicitly closes an owned unfinished child resource
- **THEN** the assignment reports stopped with cause close and releases admission
- **AND** any uncertainty about process termination is reported without deleting native history

#### Scenario: Close after an unacknowledged interrupt

- **WHEN** Pi has not acknowledged an interrupt and the parent explicitly closes the known child resource
- **THEN** whether native close succeeds or fails, `shepard_inspect` and replay retain `pendingControl: interrupt`,
  `activity: unknown`, and a diagnostic explaining that Pi has not acknowledged the interrupt
- **AND** the resource retains its identity; confirmed closure sets `open: false`, but neither an abort request nor a
  failed close alone marks it closed

### Requirement: Activity and connection are independent

`activity` SHALL be `working`, `idle`, `waiting_for_parent`, `waiting_for_permission`, or `unknown`, based on
observations. Child `connection` SHALL be `connected`, `disconnected`, or `unknown` when reported. Task outcome,
connection, activity, and native resource lifetime SHALL be independent: idle does not mean completed, an absent pane or
terminal does not prove process exit, and lost communication does not establish a successful outcome.

#### Scenario: Child becomes idle without completing

- **WHEN** a child finishes a model turn without calling its completion tool
- **THEN** its task remains running with observed idle activity, not completed

### Requirement: Actionable operational failures

Unavailable dependencies, failed startup, and broken communication SHALL produce explicit diagnostics. Before a terminal
outcome, a failed launch SHALL NOT appear successfully running; partial launches SHALL identify any known owned pane,
core terminal or session. Shepard SHALL NOT fall back to another execution mode, unrestricted agent, or alternate model.
Failed outcome recording SHALL NOT be acknowledged as accepted completion.

#### Scenario: Herdr fails after partial startup

- **WHEN** an unexpected launch failure is observed after native resource creation but before any terminal outcome is
  accepted
- **THEN** the parent sees a failed task and any known owned resource/session reference, not a running or completed task

#### Scenario: Native startup fails after an accepted terminal outcome

- **WHEN** an already-owned native startup operation unexpectedly fails after the task accepts a terminal outcome
- **THEN** the failure remains observable diagnostically with any known resource or session references
- **AND** the first accepted terminal outcome remains unchanged
- **AND** existing publication and resource-ownership limitations still apply, without process-termination claims,
  automatic closure, retries or new diagnostic persistence machinery

#### Scenario: Pane acquisition settles after retirement starts

- **WHEN** a pending launch reports an acquired pane or core terminal after its assignment is stopped or lifecycle
  teardown begins
- **THEN** known resource/session references remain available in the resulting diagnostics and the first terminal
  outcome remains unchanged
- **AND** unobserved closure or process termination is not claimed

#### Scenario: Retirement between native startup commands

- **WHEN** TUI pane acquisition has been handed off and the parent retires before it returns
- **THEN** the returned pane is claimed and its known reference is preserved in diagnostics
- **AND** existing cancellation prevents handing off any subsequent startup command, including agent start
- **AND** already-started native operations remain owned and are joined under their existing bounds
- **AND** no cancellation of an already-handed-off command, process termination or automatic pane closure is promised

### Requirement: Validate Shepard replay records

Replay SHALL fail fast on malformed Shepard-owned records, including invalid kinds/statuses and missing required
identity fields, with a labeled Shepard initialization cause. It SHALL NOT skip, repair, salvage or migrate records.
This validation SHALL cover only Shepard's own records, not Pi's native storage format or other extensions' data.

#### Scenario: Malformed Shepard history

- **WHEN** replay encounters a Shepard record with an invalid kind/status or missing required identity
- **THEN** initialization fails with a labeled cause identifying the incompatible Shepard record
- **AND** no record is silently skipped, repaired, salvaged or migrated

#### Scenario: Other native history data

- **WHEN** active history contains Pi entries or other extensions' records alongside valid Shepard records
- **THEN** Shepard's replay validator does not validate those unrelated storage formats

#### Scenario: Replay before acquisition

- **WHEN** a valid child record was written before resource acquisition
- **THEN** replay restores the child without a resource

#### Scenario: Round-trip an acquired resource

- **WHEN** a child with a tagged pane or terminal is recorded and replayed
- **THEN** the child's resource kind, ID and recorded open state are unchanged, without probing or relaunching it

#### Scenario: Reject unsupported resource records

- **WHEN** a Shepard record contains `paneId` or `paneOpen` (including a complete old pair without `resource`), a
  malformed resource, or a resource on a workflow
- **THEN** normal record validation fails; replay neither normalizes the record nor treats it as a child awaiting
  acquisition

### Requirement: Shared bounded admission

Direct and workflow children SHALL share configured-execution's per-parent limit. Starting/running, blocked, idle and
unknown unfinished children SHALL retain slots; terminal outcomes or explicit close SHALL release them without requiring
native resource closure. Hiding work SHALL NOT release admission: count parent-owned execution, not the visible list.
Unreferenced queued/pre-dispatch work SHALL NOT dispatch there; queued work SHALL remain cancellable without launching a
pane or core terminal.

#### Scenario: Workload exceeds available slots

- **WHEN** accepted launches exceed the parent's active-child limit
- **THEN** excess work remains queued until a slot is released
- **AND** a cancelled queued task does not subsequently launch

#### Scenario: Hiding work does not free admission

- **WHEN** navigation hides an unfinished child that already holds an admission slot
- **THEN** that slot remains consumed under the shared parent limit
- **AND** hidden queued or pre-dispatch work does not dispatch into the selected branch

### Requirement: Explicit child completion tool

`shepard_complete({response: string})` SHALL record the active child's text response and return
`{taskId, status: "completed"}` only after the parent accepts that completion. Later submissions SHALL NOT replace the
first terminal outcome. Assistant text, idleness, settlement, process exit, and native resource closure (pane or core
terminal) SHALL NOT substitute for this tool call. Workflow result transformation and validation SHALL remain the
workflow's responsibility.

#### Scenario: Record the explicit response

- **WHEN** the owning child successfully submits its response through the completion tool
- **THEN** the parent records completed status and that response

#### Scenario: Child completes inside a structured workflow

- **WHEN** a workflow child successfully submits its text response through `shepard_complete`
- **THEN** the child task completes and `ctx.run` resolves with that text in its `response` field, not a validated
  workflow result
- **AND** workflow code constructs or parses its JSON-compatible result and returns it for runtime validation against
  `outputSchema`
- **AND** the workflow completes only if its result validates and all its children are terminal; uncaught parsing errors
  or invalid output fail the workflow without changing the completed child's outcome

#### Scenario: Completion acknowledgement is lost

- **WHEN** the endpoint is lost before the child receives its completion acknowledgement
- **THEN** its completion call fails explicitly rather than hanging or claiming success
- **AND** any outcome already recorded by the parent remains unchanged and inspectable, without replaying the assignment

### Requirement: Task control tools

`shepard_interrupt({taskId: string})` SHALL request native child abort. `shepard_stop({taskId: string})` SHALL cancel
queued work and request cancellation of unfinished tasks and descendants. `shepard_close({taskId: string})` SHALL close
only an owned child resource (TUI pane or core terminal), or relinquish a resource-less queued or starting child without
claiming closure/termination. Successful controls SHALL return current, branch-visible `TaskDetail`. Subject to existing
visibility and retirement rules, close SHALL return detail only after confirmed native closure (including an owned core
terminal verified as already finished) or valid pre-acquisition relinquishment, and only if joined IPC cleanup succeeds.
If ownership cannot be verified, native close fails or remains unconfirmed, or joined cleanup fails, that caller SHALL
receive a failed tool result with its own cause or causes, not detail with a warning. A native failure with successful
cleanup reports the native cause; if both fail, the result reports both causes. Cleanup failure alone reports the
cleanup cause. `shepard_inspect` SHALL report the latest branch-visible state: cleanup failure does not undo confirmed
closure (`open: false`), give a resource to a resource-less child, or reacquire admission. Neither native nor cleanup
failure establishes closure. Controls SHALL preserve cancellation confirmation rules and immutable outcomes, never infer
completion, and never close unrelated resources.

#### Scenario: Relinquish a recovered pane-less starting task

- **WHEN** the parent explicitly closes a recovered child whose status is starting and no owned resource is known
- **THEN** the assignment becomes stopped with cause close and releases its admission slot
- **AND** with successful joined cleanup, close returns current, branch-visible `TaskDetail`; if cleanup fails, the call
  fails with the cleanup cause and the child remains resource-less with its slot released
- **AND** neither result claims native closure or process termination

#### Scenario: Close while pane acquisition is in flight

- **WHEN** the parent closes a live starting child before native resource acquisition reports its result
- **THEN** the assignment becomes stopped with cause close, releases its slot, and does not dispatch its prompt
- **AND** any later reported resource reference remains available in diagnostics without claiming unobserved closure or
  process termination

#### Scenario: Cancel queued work

- **WHEN** the parent stops a queued child assignment
- **THEN** it reports stopped with cause stop and never launches a native resource

#### Scenario: Verify the core terminal belongs to the task

- **WHEN** Shepard launches a sub-agent with its task identity label
- **THEN** it claims only a valid local child address returned with the expected parent and label
- **AND** before killing a terminal at that address it verifies the task label; a mismatch fails without a kill

#### Scenario: Close a core sub-agent

- **WHEN** explicit close targets an owned core terminal
- **THEN** only that terminal is targeted, not its parent, a sibling, or an identically named TUI resource
- **AND** Shepard records closure only on native confirmation; it does not delete session history, infer a task result
  or claim unobserved termination

#### Scenario: A later confirmed close does not erase an earlier caller's failure

- **WHEN** the first caller's native close fails and that caller is still waiting for its IPC cleanup to finish
- **AND** a second explicit close of the same task and resource confirms native closure before that cleanup finishes
- **THEN** the first call reports its own native failure and, if its joined cleanup also fails, its cleanup cause
- **AND** the second call returns current, branch-visible `TaskDetail` if its joined cleanup succeeds; if that cleanup
  fails, the second call fails with its own cleanup cause
- **AND** in either case subsequent inspection shows the same resource identity with `open: false`; neither caller's
  failure undoes the confirmed closure or changes the task's terminal outcome

#### Scenario: Close while core terminal acquisition is in flight

- **WHEN** explicit close relinquishes a starting core child before the native launch returns
- **THEN** the assignment is not dispatched and a later returned terminal address is retained without claiming closure

#### Scenario: Concurrent closes of distinct tasks with the same core terminal address

- **WHEN** core B is selected and the parent concurrently closes a task recovered from core A and a new task on B, both
  recorded with resource kind `terminal` and id `t7`
- **THEN** a successful ownership check and confirmed close of B's terminal apply only to B's task
- **AND** A's task reports that ownership could not be confirmed and does not record closure
- **AND** concurrent requests for the same task and resource still share one in-flight close operation

#### Scenario: Close a recovered current-format child

- **WHEN** the parent closes a recovered child with a tagged resource
- **THEN** Shepard routes close by its recorded kind and targets only the owned child; for core it verifies the task
  label on the selected terminal before killing it
- **AND** on confirmed closure it retains the resource identity and records `open: false`

#### Scenario: Closing a recovered task cannot target a different host

- **WHEN** the current native context cannot confirm the recovered core terminal belongs to this task
- **THEN** that close call fails with the ownership failure without targeting a different resource
