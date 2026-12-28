# delegation Specification

## Purpose

Delegate work to interactive Pi children in Herdr while preserving human supervision, explicit task outcomes, and
concise parent-side communication without replacing Pi's native conversation interface.

## Requirements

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

### Requirement: One owning parent per child

Each child SHALL have one owning parent Pi session; workflow children SHALL identify their workflow task. Parent tools
SHALL address only current-parent tasks. Routing SHALL use the launch binding, not text or caller-supplied destinations.
Non-handshake child calls SHALL require the current validated binding. Bound children SHALL refuse identity-changing
native session switches/forks with an explanation, preserving ordinary interaction and same-session reload.

#### Scenario: Two separate parents

- **WHEN** parent session A launches child A and parent session B launches child B
- **THEN** progress and questions from child A go to parent A, and those from child B go to parent B
- **AND** neither child is shared between the two parents

#### Scenario: Bound child refuses identity changes

- **WHEN** an operator attempts a native session switch or fork that would change a bound child's launch identity
- **THEN** the command is cancelled with an explanation before the identity changes
- **AND** ordinary interaction and same-session reload remain available

#### Scenario: A superseded channel calls the parent

- **WHEN** a previously validated channel makes a non-handshake call after another binding has replaced it
- **THEN** the call fails current-binding authorization
- **AND** that authorization remains independent of readiness, terminal task status and selected-branch visibility

### Requirement: Permission-system integration boundary

The child SHALL retain its interactive TUI. pi-permission-system SHALL own permission initialization, service discovery,
pre-readiness blocking before hooks, authorization, approval routing, human decisions, and request lifetimes. Shepard
SHALL supply exact-session launch identity, use the documented integration, consume readiness/waits, and establish a
fresh binding after reload. It SHALL NOT implement a second permission service, permission-verdict tools, or
readiness-driven tool selection.

#### Scenario: Reload preserves native selection ownership and fresh binding

- **WHEN** the child session reloads
- **THEN** Pi owns its normal tool reload behavior and Shepard does not restore a saved tool selection
- **AND** Shepard establishes a fresh permission binding for the actual child session
- **AND** assignment dispatch follows configured-execution's
  [Initialize before task dispatch](../configured-execution/spec.md#requirement-initialize-before-task-dispatch)

#### Scenario: Reload replaces a same-launch connection

- **WHEN** a reloaded child presents a cooperatively validated replacement for the same launch
- **THEN** the replacement can become usable without waiting for the previous socket's close callback
- **AND** an unidentified candidate cannot evict the current binding

#### Scenario: Child needs human approval

- **WHEN** a child makes a tool call for which pi-permission-system requires human approval
- **THEN** that package presents and resolves its permission request through its human interface
- **AND** Shepard reflects the reported permission wait independently of task completion

### Requirement: Task identity and summary records

Each accepted child or workflow SHALL have one opaque string `taskId`. A `TaskSummary` SHALL contain `taskId`, `kind`
(`child` or `workflow`), `parentSessionId`, `status` and `activity`. Child summaries SHALL include `initialName` when
recorded, `connection` when known and `parentTaskId` for workflow children. Stopped summaries SHALL include `cause`.
These fields SHALL retain their meanings across list, inspect, wait and control tools.

#### Scenario: Identify a workflow child

- **WHEN** a workflow launches a child
- **THEN** the child has its own `taskId`, its owning Pi `parentSessionId`, and the workflow's `taskId` as
  `parentTaskId`
- **AND** listing tasks does not confuse the workflow invocation with its child session

#### Scenario: Distinguish children with duplicate names

- **WHEN** a direct child and a workflow child have the same initial name
- **THEN** `shepard_list` pairs that name with each distinct child ID and `shepard_inspect` returns it in each detail
- **AND** the workflow invocation has no `initialName` and the parent still addresses each child by `taskId`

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

### Requirement: Task statuses and terminal outcomes

`status` SHALL be `queued`, `starting`, `running`, `completed`, `failed`, or `stopped`. Admission SHALL move queued
children to starting; prompt handoff to Pi SHALL move them to running, not prove acceptance/execution. Before a terminal
outcome, observed startup/execution failures SHALL produce failed; expected cancellation follows control rules. Child
completion SHALL require its completion tool; workflow completion SHALL follow its spec. The first terminal outcome
SHALL remain unchanged.

#### Scenario: Native preflight is not observable

- **WHEN** an initialized child's assignment has been handed to Pi's API but native preflight exposes no execution
  observation
- **THEN** running status records submission only, not proof that execution began
- **AND** activity remains unknown where native execution state cannot be determined

#### Scenario: Completion arrives after cancellation

- **WHEN** a child's task has already settled as stopped and a late completion submission arrives
- **THEN** its recorded stopped outcome is unchanged and the submission fails rather than replacing it

#### Scenario: Child exits unfinished

- **WHEN** a child process exits before explicit completion
- **THEN** its task reports failed, or retains an already recorded stopped outcome, with the observed diagnostic
- **AND** process exit never supplies a completed result

### Requirement: Activity and connection are independent

`activity` SHALL be `working`, `idle`, `waiting_for_parent`, `waiting_for_permission`, or `unknown`, based on
observations. Child `connection` SHALL be `connected`, `disconnected`, or `unknown` when reported. Task outcome,
connection, activity, and native resource lifetime SHALL be independent: idle does not mean completed, an absent pane or
terminal does not prove process exit, and lost communication does not establish a successful outcome.

#### Scenario: Child becomes idle without completing

- **WHEN** an unfinished child reaches normal Pi settlement after any applicable completion reminders
- **THEN** its task remains running with observed idle activity, not completed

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

### Requirement: Separate role-specific tools

The parent SHALL expose the eleven parent tools specified below as individual tools, not actions of a single tool. The
child SHALL expose `shepard_progress`, `shepard_ask`, and `shepard_complete`, not the parent tools. Each tool SHALL use
a schema containing only its documented inputs and Pi's native argument validation. Invalid references, closed
questions, unavailable connections, and runtime errors SHALL produce failed tool results with actionable diagnostics.

#### Scenario: Discover the parent interface

- **WHEN** Pi presents Shepard's parent tools to the model
- **THEN** each documented operation has its own tool name and input schema
- **AND** there is no shared `action` parameter or inline agent-definition parameter

### Requirement: Catalog tool

`shepard_catalog()` SHALL return `{agents, workflows, diagnostics}`. Each agent entry SHALL contain `name` and
`description`; each workflow entry SHALL additionally contain `inputSchema` and `outputSchema`. Definition diagnostics
SHALL identify the affected installed definition and its error, without presenting an invalid definition as runnable.
Listing SHALL include symlink-installed definitions accepted by named lookup and SHALL NOT read or validate execution
concurrency settings.

#### Scenario: Discover workflow arguments

- **WHEN** the parent calls `shepard_catalog` with no arguments
- **THEN** it receives installed agent descriptions, workflow contracts, and any definition diagnostics

#### Scenario: Catalog does not depend on launch settings

- **WHEN** definitions are listed while execution concurrency settings are invalid
- **THEN** catalog results and definition diagnostics remain available without reading those settings
- **AND** a subsequent launch still validates refreshed execution settings and reports their error

### Requirement: Direct start tool

`shepard_start({agent: string, name: string, prompt: string})` SHALL require a Pi session name, select the installed
`agent` and return `{taskId: string, initialName: string}` on acceptance. No model, instruction, tool-policy, workspace
or session identity override inputs SHALL be exposed. Launch SHALL use the parent's cwd and configured-execution
initialization rules. Acceptance SHALL NOT imply completed initialization or execution.

#### Scenario: Start an agent

- **WHEN** the parent submits `agent: "reviewer"`, `name: "  Check parser tests  "` and a text prompt
- **THEN** it receives the task ID and `initialName: "Check parser tests"` even if the assignment queues
- **AND** the child starts with `Check parser tests` as its Pi session name and `reviewer` as its installed agent

#### Scenario: Direct start has no usable name

- **WHEN** the parent's JSON arguments omit `name` or supply an invalid session name
- **THEN** the tool reports a `name` error before creating a task or starting a child
- **AND** it does not substitute the agent name or prompt

### Requirement: Workflow invocation tool

`shepard_workflow({name: string, args: JSON})` SHALL select an installed workflow, validate arguments against its input
contract, and return `{taskId: string}` for an accepted invocation without waiting for completion. Its output and child
execution SHALL follow the workflows specification. Invalid inputs SHALL fail without invoking its handler.

#### Scenario: Start a workflow

- **WHEN** the parent supplies an installed workflow name and valid arguments
- **THEN** it receives a workflow task ID whose detail exposes the invocation's children and eventual result

### Requirement: List and inspect tools

`shepard_list()` SHALL return `{tasks: TaskSummary[]}` for the current parent session.
`shepard_inspect({taskId: string})` SHALL return that task's `TaskDetail`, including its recorded outcome or diagnostic
without requiring a full transcript. Oversized model-facing results SHALL use Pi's normal truncation facilities and
provide a complete native history reference for further inspection.

#### Scenario: Retrieve a result

- **WHEN** the parent inspects a completed child task ID
- **THEN** it receives the immutable text response, status, identity, and available session references

### Requirement: Branch reference visibility

Navigation SHALL select task references, not rewind execution. A retained reference SHALL expose the same live task,
first accepted outcome, current questions, workflow controller, resources and admission state, even through older
history. Cancelled navigation SHALL leave live state and connections intact. Historical references SHALL NOT create live
execution; navigation alone SHALL NOT apply cold-recovery loss rules.

#### Scenario: Retained task through older history

- **WHEN** navigation selects older history that retains a live task's reference
- **THEN** inspection and ongoing work use that same live task, including its current questions and first accepted
  outcome
- **AND** its connection, workflow controller, resources and admission state are not reconstructed from the older
  snapshot

#### Scenario: Navigation is cancelled

- **WHEN** a native navigation attempt is cancelled
- **THEN** existing connections and live task state remain unchanged without rollback or reconnection

### Requirement: Publication on the selected branch

Shepard SHALL authorize existing-task facts, notifications and pre-dispatch work against Pi's actual current branch at
the append or native-handoff boundary, including before its post-tree handler runs. Absent tasks SHALL NOT publish or
dispatch there. Already-started native operations SHALL remain owned. Operations or messages already handed to Pi SHALL
NOT be promised recall, branch-pinned delivery or stronger persistence.

#### Scenario: Absent-task report during a post-tree await gap

- **WHEN** Pi has selected a branch lacking a task reference and another post-tree handler is still awaiting
- **THEN** an absent task's report appends no task facts and submits no new parent notification before Shepard's own
  post-tree handler runs
- **AND** cached visibility or ownership does not authorize publication

#### Scenario: Asynchronous work spans navigation

- **WHEN** a reply, control or workflow continuation settles after navigation
- **THEN** any new task-fact append or notification handoff checks the actual selected branch at that boundary
- **AND** already-submitted native operations remain owned without promising recall or applying recovery to retained
  tasks

### Requirement: Wait tool

`shepard_wait({taskIds: string[], timeoutMs: integer})` SHALL require nonempty task IDs and timeout 1–2,147,483,647 ms
inclusive. Larger values SHALL fail explicitly, never clamp. It SHALL return `{reason, tasks: TaskDetail[]}`, reason
`terminal`, `question`, or `timeout`. A selected terminal outcome or pending question, including workflow-child
questions, SHALL release the wait. Timeout SHALL return current status without cancelling tasks; parent-turn
cancellation SHALL cancel only the wait.

#### Scenario: Timeout boundaries

- **WHEN** the parent supplies valid task IDs and timeoutMs is 1 or 2,147,483,647
- **THEN** the timeout is accepted in milliseconds without clamping or overflow

#### Scenario: Timeout exceeds the supported range

- **WHEN** timeoutMs is 2,147,483,648 or larger
- **THEN** the tool fails explicitly instead of silently clamping the timeout or starting an overflowing timer

#### Scenario: Workflow child needs a reply

- **WHEN** the parent waits for a workflow and one of its children asks a question
- **THEN** waiting returns reason question and details identifying that child and question

#### Scenario: Wait timeout

- **WHEN** the timeout expires before an outcome or question is available
- **THEN** waiting returns reason timeout with current task details and leaves the tasks running

### Requirement: Guidance tool

`shepard_send({taskId: string, message: string})` SHALL hand guidance to the connected owned child's Pi API and return
`{taskId, submitted: true}`. Native submission SHALL mean API handoff, not acknowledgement of acceptance, queuing, or
execution. It SHALL NOT promise durable delivery or restart the assignment. A completed child's retained, connected
session SHALL remain addressable without changing its result. Guidance SHALL NOT reopen a closed workflow child.

#### Scenario: Guidance during execution

- **WHEN** the parent sends guidance to an active connected child
- **THEN** the input is handed to that child's Pi API without creating another agent runtime
- **AND** submitted true does not acknowledge native acceptance, queuing, or execution

#### Scenario: Guidance after automatic cleanup

- **WHEN** the parent sends guidance to a workflow child whose session has closed
- **THEN** the call fails explicitly without relaunching the child or changing its recorded response

### Requirement: Question reply tool

`shepard_reply({taskId: string, questionId: string, message: string})` SHALL resolve exactly that child's pending
question and return `{taskId, questionId, replied: true}`. The question SHALL be an existing Shepard question; stale,
cancelled, or unrelated question references SHALL fail instead of answering another question. Permission requests SHALL
remain a separate pi-permission-system interface, not inputs to this tool.

#### Scenario: Answer the pending question

- **WHEN** the parent replies to a pending question ID for its child
- **THEN** only that blocked question call receives the reply

#### Scenario: Delayed reply or cancellation traffic

- **WHEN** a question is already answered or cancelled and a delayed reply confirmation or cancellation arrives
- **THEN** its recorded question outcome is not reopened and another question is not affected
- **AND** a local question outcome does not establish reliable remote delivery or native execution cancellation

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

### Requirement: Child progress tool

`shepard_progress({message: string})` SHALL send a progress record `{taskId, message, postTask: boolean}` to the owning
parent and return `{taskId, postTask}`. The launch binding SHALL supply task identity. Progress SHALL be available in
inspection and native parent notifications, and SHALL NOT imply completion.

#### Scenario: Report progress

- **WHEN** an active child calls its progress tool
- **THEN** only its owning parent receives the record, with postTask false and no task-outcome change

### Requirement: Blocking child question tool

`shepard_ask({question: string})` SHALL create `{taskId, questionId, question, postTask}` and block for reply or
cancellation, returning `{taskId, questionId, reply: string, postTask}` on reply. Stop, interrupt, close,
workflow-descendant cancellation and validated replacement SHALL cancel affected pending questions locally and
best-effort notify the child, even during startup, independently of abort confirmation. Observed cancellation or
endpoint loss SHALL release child waits with an error.

#### Scenario: Stop a questioning child

- **WHEN** a task is stopped while its child waits for a parent reply
- **THEN** the parent-owned question is cancelled; when the child observes cancellation or endpoint loss, its call is
  released without a fabricated reply

#### Scenario: Delayed registration during pending control

- **WHEN** a delayed question registration reaches the parent while stop or interrupt is pending for that assignment
- **THEN** it does not create another pending parent question for the cancelling assignment
- **AND** any question-call failure does not establish that native abort was confirmed

#### Scenario: Consistent question cancellation across controls

- **WHEN** stop, interrupt, close or workflow-descendant cancellation affects a pending question, including during
  startup
- **THEN** local question cancellation does not wait for native abort confirmation and child notification is best-effort
- **AND** the child releases its wait when it observes cancellation, without a fabricated answer or delivery guarantee
- **AND** legitimate later post-task interaction is not prohibited by an earlier question's cancellation

#### Scenario: Questions during validated replacement

- **WHEN** a validated replacement retires a connection with pending parent questions
- **THEN** those questions are cancelled locally without waiting for the old socket's close callback
- **AND** their history is preserved but they are no longer advertised as answerable through the replacement, and stale
  replies fail
- **AND** late old-channel callbacks cannot cancel legitimate replacement questions, including post-task questions
- **AND** child notification remains best-effort, without new question generations, acknowledgements or
  delivery-ordering guarantees

#### Scenario: Invalid candidate leaves questions intact

- **WHEN** an unidentified or invalid candidate arrives while the validated binding has pending parent questions
- **THEN** it does not disturb that binding or its questions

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

### Requirement: Bounded child completion reminders

Before normal Pi settlement, if a dispatched child has reminders left and no completion acknowledgement, Shepard SHALL
add a reminder to the child conversation to call `shepard_complete` with its final text and ask Pi to continue. If Pi
reports pending input or a continuation already requested at that settlement, Shepard SHALL skip the reminder without
spending the budget. Shepard SHALL issue at most three reminders per assignment. Reminders SHALL NOT record a task
outcome.

#### Scenario: A child omits explicit completion

- **WHEN** a child would settle normally without acknowledged completion and still has reminders available, and Pi
  reports neither pending input nor a continuation already requested at that settlement
- **THEN** Shepard adds one reminder to the child conversation and asks Pi to continue without requiring the parent to
  send guidance

#### Scenario: Pending input takes precedence

- **WHEN** Pi reports pending input, even a context-only note that will not trigger another turn
- **THEN** Shepard skips the reminder without spending the budget, even if the child goes idle

#### Scenario: Completion succeeds before the budget is exhausted

- **WHEN** the parent accepts a child's `shepard_complete` call and the child receives the acknowledgement before
  settlement
- **THEN** Shepard sends no further reminders, including on later interaction in the retained child session
- **AND** the parent's recorded response remains the sole result

#### Scenario: Completion fails on a live connection

- **WHEN** `shepard_complete` fails while the child remains connected and its assignment is still unfinished
- **THEN** the failed call does not disable, reset, or spend the remaining reminders

#### Scenario: Three reminders do not produce completion

- **WHEN** a child whose assignment is still running would settle normally again after using all three reminders
- **THEN** Shepard sends no fourth reminder and lets Pi settle normally
- **AND** the task stays `running` and retains its admission slot; no terminal outcome is sent to the parent or waiting
  workflow
- **AND** manual guidance and explicit completion remain available, without replenishing the reminder budget

#### Scenario: Native execution or the binding ends

- **WHEN** the child hits a terminal native error, is aborted, or loses its connection to the owning parent
- **THEN** Shepard does not inject a reminder for that event and preserves the existing error, cancellation, or
  disconnect behavior

#### Scenario: The child reloads

- **WHEN** an already-dispatched child reloads into a fresh binding without another assignment dispatch
- **THEN** Shepard discards any remaining reminder budget and sends no further automatic reminders for that assignment,
  even after manual follow-up
- **AND** Shepard does not replay the assignment

### Requirement: Task outcome and session lifetime are separate

Completion SHALL NOT require closing the child Pi session. Subsequent human interaction SHALL NOT change the recorded
result or automatically reopen a workflow. Further progress and questions SHALL have postTask true, and the parent SHALL
decide how to handle them. Disconnected post-task communication SHALL fail explicitly without changing the result.

#### Scenario: Operator continues after completion

- **WHEN** the operator interacts with a completed child that remains connected
- **THEN** its native Pi session remains usable and further progress/questions are marked post-task
- **AND** the original result remains unchanged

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

### Requirement: Native history and honest recovery

Task references, persisted outcomes and session locations SHALL remain retrievable from active native history after
compaction. Actual cold recovery SHALL use only that validated branch without relaunch or reconstructed workflow
execution: missing connections remain unknown/disconnected, pending questions are cancelled and lost coordinators stop
with cause coordinator_lost. Navigation SHALL NOT apply these loss rules to retained live work or imply cross-branch
synchronization.

#### Scenario: Unreferenced launch settles after navigation

- **WHEN** a pending launch settles after navigation to a branch lacking its task reference
- **THEN** it does not append that task's facts or dispatch its assignment into the selected branch
- **AND** already-started native operations and acquired resources remain owned, with known references in diagnostics

#### Scenario: Cold recovery from older history

- **WHEN** the parent actually cold-recovers from an older branch that lacks facts retained by a previous live owner
- **THEN** recovery uses only validated records present on that branch
- **AND** it does not backfill history, synchronize branches or reconstruct lost workflow execution

#### Scenario: Parent compacts

- **WHEN** the parent conversation is compacted
- **THEN** it can still list delegated task references and inspect recorded outcomes from native history

#### Scenario: Parent restarts without a child connection

- **WHEN** history names a formerly active child with no current connection
- **THEN** its known session reference and uncertain live state remain inspectable without relaunch or inferred success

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

### Requirement: Dependent-tool initialization diagnostics

After parent initialization fails, dependent tools SHALL include that attempt's cause; a new attempt SHALL supersede it
and the original rejection SHALL still reach Pi. Child reinitialization failures after readiness SHALL reach the
task/diagnostic owner, not only an already-settled readiness wait. Accepted terminal outcomes SHALL remain unchanged and
current initialization causes SHALL remain usable. Malformed Shepard history SHALL fail rather than be skipped or
salvaged.

#### Scenario: Initialization failure remains usable by dependent tools

- **WHEN** parent initialization rejects because a Shepard-owned history record has an invalid task reference
- **THEN** Pi receives the original rejection and subsequent dependent Shepard tool errors include its cause rather than
  only saying not initialized
- **AND** no history record is silently skipped or repaired

#### Scenario: A later initialization attempt supersedes the cause

- **WHEN** another parent initialization attempt starts after a failed attempt
- **THEN** the previous failure is superseded normally, rather than remaining as a stale diagnostic for the new attempt
- **AND** later failure errors identify the new cause, or successful initialization restores normal tool operation

#### Scenario: Reinitialization fails after readiness

- **WHEN** an already-ready child fails a later initialization attempt
- **THEN** its current cause is surfaced through the task/diagnostic owner rather than lost in a settled readiness wait
- **AND** any accepted terminal outcome remains unchanged

### Requirement: Child bridges tolerate long temporary directory paths

Shepard SHALL provide each admitted child with a distinct, reachable private endpoint even when the parent’s `TMPDIR` is
too long to use in a Unix socket pathname. This SHALL NOT require changing `TMPDIR` or configuring another location.

#### Scenario: Two active children under a long TMPDIR

- **WHEN** a parent with such a `TMPDIR` requests two children and both are admitted concurrently
- **THEN** both children can connect to their assigned endpoints and exchange task-specific messages with the parent
- **AND** the parent receives each message for its intended task without either connection displacing the other

### Requirement: Workflow notifications follow task ownership

Workflow child outcomes SHALL reach the workflow and remain inspectable without a parent notice. Blocking questions
SHALL request a turn and release matching waits. Progress SHALL use the next turn. For each visible direct child
outcome, Shepard SHALL request one follow-up at parent settlement or immediately outside a run. A successful
`shepard_wait` or `shepard_inspect` returning that child's terminal detail before handoff SHALL suppress that notice.
Shepard SHALL NOT recall or replay notices.

#### Scenario: Four workers finish

- **WHEN** four workflow children complete and the workflow returns their aggregate report
- **THEN** no child completion queues a separate parent message
- **AND** the workflow receives the outcomes and the parent can inspect each visible child response

#### Scenario: The workflow handles a non-successful step

- **WHEN** a workflow child fails or stops
- **THEN** the workflow receives the terminal outcome without a separate child status notification to the parent

#### Scenario: The workflow needs a decision

- **WHEN** a workflow child reports progress and then asks a blocking question
- **THEN** progress does not start a turn, but the question requests a follow-up with the child and question IDs
- **AND** a parent waiting on the workflow receives the question and can reply to that child

#### Scenario: A direct child completes alongside a workflow

- **WHEN** a direct child and a workflow finish during a parent run and the parent reads only the workflow result
- **THEN** Shepard requests a follow-up only for the unread, visible direct child at `agent_settled`

#### Scenario: The parent reads all direct child results

- **WHEN** direct children finish during a parent run and successful `shepard_wait` or `shepard_inspect` calls return
  each child's terminal detail before settlement
- **THEN** Shepard submits no terminal follow-up for those children during the run or at settlement
- **AND** the outcomes remain inspectable without closing any child session

#### Scenario: A wait returns several outcomes

- **WHEN** three visible direct children complete, fail and stop respectively during one parent run
- **AND** a single wait returns the completed and failed children's terminal details before settlement
- **AND** no wait or inspect returns the stopped child's terminal detail before settlement
- **THEN** Shepard requests a follow-up only for the stopped child at settlement

#### Scenario: The parent has not read the outcome

- **WHEN** two visible direct children finish during a run and the parent only lists tasks, uses control tools, cancels
  a read or receives nonterminal details
- **THEN** Shepard waits through any intermediate `agent_end` and requests one follow-up per child at `agent_settled`

#### Scenario: A direct child finishes outside a parent run

- **WHEN** a visible direct child finishes outside a parent run
- **THEN** Shepard requests a follow-up immediately and a later read neither recalls nor repeats it

#### Scenario: A pending notice loses its destination

- **WHEN** a direct child finishes during a run and its reference is absent from the selected branch at handoff, or the
  parent session shuts down or is replaced before handoff
- **THEN** Shepard sends no notice for that outcome and does not replay it when the task is visible again

#### Scenario: A finished child still needs a reply

- **WHEN** a direct child reports progress and asks a blocking question after completion during a parent run
- **THEN** Shepard queues progress for the next turn and immediately requests a follow-up for the question
- **AND** the outcome notice stays pending until settlement unless a wait or inspect returns the terminal detail

#### Scenario: A question releases a wait that also returns an outcome

- **WHEN** a wait returns `reason: question` and includes a direct child's terminal detail before handoff
- **THEN** Shepard suppresses that child's pending outcome notice without suppressing the question or any outcome not
  returned by the wait

### Requirement: Notify only about unread workflow outcomes

Shepard SHALL attempt one native follow-up per visible terminal workflow. During a parent run (`agent_start` through
`agent_settled`), it SHALL defer handoff until settlement. Outside a run it SHALL hand off immediately. A successful
`shepard_wait` or `shepard_inspect` returning that workflow's terminal detail before handoff SHALL suppress the notice.
Shepard SHALL NOT recall submitted messages or replay notices from history.

#### Scenario: Wait returns the report during the parent run

- **WHEN** the parent waits on a workflow, receives its completed result and reports it before settling
- **THEN** Shepard sends no workflow status message during that run or at settlement

#### Scenario: Inspect reads one of two results

- **WHEN** two workflows finish during one parent run and the parent inspects only the first terminal workflow
- **THEN** only the second workflow requests a follow-up at settlement

#### Scenario: No terminal detail was returned

- **WHEN** the parent only lists tasks, reads a child, inspects a running workflow or ends a wait without its terminal
  detail
- **THEN** those actions do not suppress the workflow's later completion, failure or stop notification

#### Scenario: Idle parent has no waiter

- **WHEN** a visible workflow finishes while the parent is idle
- **THEN** Shepard requests a follow-up without waiting for another user prompt
- **AND** a subsequent read does not request another notification

#### Scenario: The parent continues after an agent run ends

- **WHEN** a workflow finishes during a parent run and Pi emits `agent_end` before a retry or queued continuation
- **THEN** the notice stays pending until `agent_settled` unless the parent reads the terminal detail first

#### Scenario: Manual compaction outside a parent run

- **WHEN** a visible workflow finishes during manual compaction outside a parent run
- **THEN** Shepard hands the follow-up to Pi immediately, even if the parent is not idle
- **AND** handoff does not depend on a later `agent_settled` event

#### Scenario: The selected branch changes before handoff

- **WHEN** a workflow finishes during a parent run but its reference is absent at notification handoff
- **THEN** the selected branch receives no notification for it

### Requirement: Graceful cleanup of owned workflow resources

On automatic workflow cleanup, Shepard SHALL request orderly Pi shutdown through the current child binding. It SHALL
close only the owned resource after confirming shutdown, never force an unconfirmed session to exit, and record
`open: false` only on confirmed closure. It SHALL report cleanup problems separately from task outcomes and preserve
native history, instruction snapshots and the existing explicit close operation.

#### Scenario: A child is still finishing its native turn

- **WHEN** workflow completion follows acceptance of a child's response before its Pi turn settles
- **THEN** automatic cleanup lets Pi finish the completion call and settle without aborting the turn or tearing down its
  bridge early
- **AND** a shutdown request, idle observation or lost connection alone does not authorize native closure

#### Scenario: Graceful shutdown leaves a TUI shell

- **WHEN** the current binding reports quit and the owned pane's shell owns the foreground group and is the only
  foreground process
- **THEN** Shepard closes only that pane, not its tab or any other pane
- **AND** this evidence suffices even though it cannot rule out a suspended Pi process
- **AND** confirmed closure preserves the pane identity with `open: false` and releases the child's private endpoint

#### Scenario: Core confirms the child has finished

- **WHEN** the selected core confirms the expected terminal address, task ownership label and finished state after
  shutdown
- **THEN** Shepard records the terminal as closed and releases the child's private endpoint without issuing a kill

#### Scenario: Safe closure cannot be established

- **WHEN** shutdown is unconfirmed, ownership is uncertain, another foreground job occupies the pane or the core
  terminal stays live
- **THEN** automatic cleanup does not close the pane, kill the terminal or claim closure
- **AND** the parent receives a diagnostic identifying the child and the problem, not a new task outcome

#### Scenario: Cleanup fails for one child

- **WHEN** native closure or endpoint cleanup fails for one workflow child
- **THEN** the parent receives the cause and cleanup of the other children still proceeds
- **AND** a confirmed closure remains recorded even if endpoint cleanup fails
- **AND** the original workflow and child outcomes remain inspectable under the existing branch visibility rules

### Requirement: Bounded automatic native cleanup

Shepard SHALL limit concurrent automatic native cleanup commands across all workflows owned by one parent. The limit
SHALL NOT consume assignment slots, delay workflow results or gate explicit operator controls. Shepard SHALL space out
repeated checks within each child's 35-second observation budget, starting when automatic cleanup begins for that child.

#### Scenario: Overlapping workflow cleanups

- **WHEN** children from multiple completed workflows exceed their parent's cleanup limit
- **THEN** automatic observations and pane closes together stay within that limit
- **AND** new assignments, reads of recorded results and explicit controls proceed under their existing rules

#### Scenario: Native state lags after quit

- **WHEN** a child reports quit but its verified core terminal stays live
- **THEN** Shepard checks promptly when capacity is available and waits longer between later checks than initial checks
- **AND** waiting for quit, command capacity or another check does not restart the budget

#### Scenario: Observation times out

- **WHEN** a visible child's observation budget expires while waiting for quit, native evidence or command capacity
- **THEN** no further automatic command starts for that attempt
- **AND** the parent operator's UI identifies the child and the timeout without starting a model turn

### Requirement: Recoverable initial child names

At acceptance, Shepard SHALL persist each direct and workflow child's resolved, validated name as immutable
`initialName` in native task history. Child summaries, details and bounded parent reminders SHALL use the recorded name
on the active branch, including after compaction and cold recovery. Shepard SHALL accept legacy records without this
field and SHALL NOT migrate them or invent names.

#### Scenario: Recover names after compaction

- **WHEN** the parent compacts its context with a direct child and a workflow child visible on the current branch
- **THEN** the next parent reminder pairs each included child ID with its recorded initial name
- **AND** if the list is truncated, the reminder keeps its existing bound, task count and inspection reference
- **AND** the full list and inspection results retain the name and task ID together

#### Scenario: Recover only recorded names on the selected branch

- **WHEN** the parent cold-recovers a branch with named children and a legacy child without `initialName`
- **THEN** the named children retain their original names and task IDs, including any duplicates
- **AND** the legacy child remains accessible by ID with no `initialName` in its summary, detail or reminder
- **AND** no task or name is recovered from an abandoned branch

#### Scenario: A malformed name is not a legacy omission

- **WHEN** a child record has an invalid `initialName` such as an unpaired surrogate
- **THEN** normal Shepard replay validation fails rather than repairing the name or treating it as absent

#### Scenario: A later Pi rename does not change task history

- **WHEN** the operator changes a child's Pi session name after acceptance
- **THEN** later child states and parent views retain the accepted `initialName`, not the live name
