# Spec Delta

## Purpose

Delegate work to interactive Pi children in Herdr while preserving human supervision, explicit task outcomes, and
concise parent-side communication without replacing Pi's native conversation interface.

## ADDED Requirements

### Requirement: Interactive background children

The system SHALL launch admitted child tasks as normal interactive Pi sessions in identified Herdr panes. The parent
SHALL receive a task reference without waiting for completion. Inspection and human interaction SHALL use the child's
native Pi TUI. Herdr's sidebar organization and workspace grouping SHALL remain outside Shepard's responsibilities.

#### Scenario: Parent continues during delegation

- **WHEN** a parent starts an installed agent with a prompt
- **THEN** it receives a task reference and can continue independent work
- **AND** the operator can inspect and interact with the child in its native Pi TUI

### Requirement: One owning parent per child

Each child task SHALL have exactly one owning parent Pi session. Workflow children SHALL additionally identify their
workflow task. Parent tools SHALL address only tasks owned by their current parent session. Child routing identity SHALL
come from the launch binding, not message text or a caller-supplied destination.

#### Scenario: Two separate parents

- **WHEN** parent session A launches child A and parent session B launches child B
- **THEN** progress and questions from child A go to parent A, and those from child B go to parent B
- **AND** neither child is shared between the two parents

### Requirement: Permission-system integration boundary

The child SHALL retain its interactive TUI while pi-permission-system owns permission initialization, service discovery,
approval routing, human decisions, and permission-request lifetimes. Shepard SHALL supply its assigned launch identity,
use the package's documented child integration, and consume its reported readiness and wait activity. Shepard SHALL NOT
implement a second permission service or expose permission-verdict tools.

#### Scenario: Child needs human approval

- **WHEN** a child makes a tool call for which pi-permission-system requires human approval
- **THEN** that package presents and resolves its permission request through its human interface
- **AND** Shepard reflects the reported permission wait independently of task completion

### Requirement: Task identity and summary records

Every accepted child assignment or workflow invocation SHALL have one opaque string `taskId`. A `TaskSummary` SHALL
contain `taskId`, `kind` (`child` or `workflow`), `parentSessionId`, `status`, and `activity`. A workflow child's
summary SHALL also contain `parentTaskId`. Stopped summaries SHALL contain `cause`; child summaries SHALL expose
`connection` when known. These fields SHALL retain their meanings across list, inspect, wait, and control tools.

#### Scenario: Identify a workflow child

- **WHEN** a workflow launches a child
- **THEN** the child has its own `taskId`, its owning Pi `parentSessionId`, and the workflow's `taskId` as
  `parentTaskId`
- **AND** listing tasks does not confuse the workflow invocation with its child session

### Requirement: Task detail records

A `TaskDetail` SHALL extend `TaskSummary` with `children` (task IDs), `questions`, and `progress` arrays, empty when
absent. Child fields `agent`, `model`, `cwd`, `sessionId`, `sessionFile`, `paneId`, and `paneOpen` SHALL be included
when known. Completed children SHALL include text `response`; completed workflows SHALL include JSON `result`. Failures
SHALL include `error`. An unconfirmed control SHALL expose `pendingControl` and its diagnostic.

#### Scenario: Inspect execution identity

- **WHEN** an initialized child is inspected
- **THEN** its detail includes the configured agent name, actual model, working directory, and known native pane/session
  references alongside its status and activity

### Requirement: Task statuses and terminal outcomes

`status` SHALL be one of `queued`, `starting`, `running`, `completed`, `failed`, or `stopped`. Admission SHALL move a
child from queued to starting; successful task dispatch SHALL move it to running. Startup or execution failure SHALL
produce failed. Child completion SHALL require its explicit completion tool; workflow completion SHALL satisfy the
workflows spec. The first terminal outcome SHALL remain unchanged by late messages or controls.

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
connection, activity, and pane lifetime SHALL be independent: idle does not mean completed, a missing pane does not
prove process exit, and lost communication does not establish a successful outcome.

#### Scenario: Child becomes idle without completing

- **WHEN** a child finishes a model turn without calling its completion tool
- **THEN** its task remains running with observed idle activity, not completed

### Requirement: Cancellation causes and confirmation

Stopped tasks SHALL identify cause `interrupt`, `stop`, `close`, or `coordinator_lost`. Interrupt SHALL retain the pane;
stop SHALL also cancel queued work and pending questions. An unconfirmed abort SHALL report its pending control and
uncertain activity, not claim the child stopped. Explicit owned-pane close SHALL relinquish the assignment while warning
if process termination is unconfirmed. Controls SHALL preserve native conversation history.

#### Scenario: Interrupt without closing

- **WHEN** the parent interrupts an executing child and native abort is confirmed
- **THEN** its task reports stopped with cause interrupt and its pane remains available

#### Scenario: Close unfinished work

- **WHEN** the parent explicitly closes an owned unfinished child pane
- **THEN** the assignment reports stopped with cause close and releases admission
- **AND** any uncertainty about process termination is reported without deleting native history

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

#### Scenario: Discover workflow arguments

- **WHEN** the parent calls `shepard_catalog` with no arguments
- **THEN** it receives installed agent descriptions, workflow contracts, and any definition diagnostics

### Requirement: Direct start tool

`shepard_start({agent: string, prompt: string})` SHALL select the installed agent and return `{taskId: string}` for an
accepted child assignment. No model, instruction, tool-policy, workspace, or session override inputs SHALL be exposed.
Launch SHALL use the parent's cwd and the configured-execution initialization rules; acceptance SHALL not imply that
initialization or execution has completed.

#### Scenario: Start an agent

- **WHEN** the parent submits a known agent name and text prompt
- **THEN** it receives the accepted assignment's task ID and can inspect initialization separately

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

### Requirement: Wait tool

`shepard_wait({taskIds: string[], timeoutMs: integer})` SHALL accept a nonempty selection and positive timeout. It SHALL
return `{reason, tasks: TaskDetail[]}`, where reason is `terminal`, `question`, or `timeout`. A selected task's terminal
outcome or pending question, including a workflow child's question, SHALL release the wait. Timeout SHALL return current
status without cancelling tasks. Parent-turn cancellation SHALL cancel only the wait itself.

#### Scenario: Workflow child needs a reply

- **WHEN** the parent waits for a workflow and one of its children asks a question
- **THEN** waiting returns reason question and details identifying that child and question

#### Scenario: Wait timeout

- **WHEN** the timeout expires before an outcome or question is available
- **THEN** waiting returns reason timeout with current task details and leaves the tasks running

### Requirement: Guidance tool

`shepard_send({taskId: string, message: string})` SHALL submit guidance to a connected owned child using that same
native Pi session's message handling. It SHALL return `{taskId, submitted: true}` after native submission, not promise
durable delivery or restart the assignment. A completed child's session SHALL remain addressable without changing its
result.

#### Scenario: Guidance during execution

- **WHEN** the parent sends guidance to an active connected child
- **THEN** the guidance enters that child's native message queue without creating another agent runtime

### Requirement: Question reply tool

`shepard_reply({taskId: string, questionId: string, message: string})` SHALL resolve exactly that child's pending
question and return `{taskId, questionId, replied: true}`. The question SHALL be an existing Shepard question; stale,
cancelled, or unrelated question references SHALL fail instead of answering another question. Permission requests SHALL
remain a separate pi-permission-system interface, not inputs to this tool.

#### Scenario: Answer the pending question

- **WHEN** the parent replies to a pending question ID for its child
- **THEN** only that blocked question call receives the reply

### Requirement: Task control tools

`shepard_interrupt({taskId: string})` SHALL request native abort for a child. `shepard_stop({taskId: string})` SHALL
cancel an unfinished child or workflow and its unfinished descendants. `shepard_close({taskId: string})` SHALL
explicitly close only an owned child pane. Each SHALL return its current `TaskDetail` on success and follow the
cancellation confirmation rules; none SHALL infer completion or close unrelated panes.

#### Scenario: Cancel queued work

- **WHEN** the parent stops a queued child assignment
- **THEN** it reports stopped with cause stop and never launches a pane

### Requirement: Child progress tool

`shepard_progress({message: string})` SHALL send a progress record `{taskId, message, postTask: boolean}` to the owning
parent and return `{taskId, postTask}`. The launch binding SHALL supply task identity. Progress SHALL be available in
inspection and native parent notifications, and SHALL NOT imply completion.

#### Scenario: Report progress

- **WHEN** an active child calls its progress tool
- **THEN** only its owning parent receives the record, with postTask false and no task-outcome change

### Requirement: Blocking child question tool

`shepard_ask({question: string})` SHALL create a parent-visible question record
`{taskId, questionId, question, postTask}` and block until reply or cancellation. It SHALL return
`{taskId, questionId, reply: string, postTask}` after a reply. Task control or endpoint loss SHALL release the wait with
an error rather than invent an answer.

#### Scenario: Stop a questioning child

- **WHEN** a task is stopped while its child waits for a parent reply
- **THEN** the pending question is cancelled and its call is released without a fabricated reply

### Requirement: Explicit child completion tool

`shepard_complete({response: string})` SHALL record the active child's text response and return
`{taskId, status: "completed"}` only after the parent accepts that completion. Later submissions SHALL NOT replace the
first terminal outcome. Assistant text, idleness, settlement, process exit, and pane closure SHALL NOT substitute for
this tool call. Workflow result transformation and validation SHALL remain the workflow's responsibility.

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

### Requirement: Task outcome and session lifetime are separate

Completion SHALL NOT require closing the child Pi session. Subsequent human interaction SHALL NOT change the recorded
result or automatically reopen a workflow. Further progress and questions SHALL have postTask true, and the parent SHALL
decide how to handle them. Disconnected post-task communication SHALL fail explicitly without changing the result.

#### Scenario: Operator continues after completion

- **WHEN** the operator interacts with a completed child that remains connected
- **THEN** its native Pi session remains usable and further progress/questions are marked post-task
- **AND** the original result remains unchanged

### Requirement: Shared bounded admission

Direct and workflow child tasks SHALL share the per-parent limit from configured-execution. Starting, running, blocked,
and idle unfinished children SHALL retain slots. Terminal assignments SHALL release slots; completed panes can remain
open. Unknown unfinished children SHALL retain slots until an outcome is observed or explicit close relinquishes them.
Queued work SHALL be cancellable without launching a pane.

#### Scenario: Workload exceeds available slots

- **WHEN** accepted launches exceed the parent's active-child limit
- **THEN** excess work remains queued until a slot is released
- **AND** a cancelled queued task does not subsequently launch

### Requirement: Native history and honest recovery

Task references, outcomes, and session locations SHALL be retrievable from the parent's native Pi history after
compaction. Missing connections SHALL report disconnected or unknown, not success or proof of process exit. Recovery
SHALL NOT replay work or resurrect workflow code. A workflow whose coordinator was lost SHALL report stopped with cause
coordinator_lost; its children's live state SHALL remain independently uncertain until observed.

#### Scenario: Parent compacts

- **WHEN** the parent conversation is compacted
- **THEN** it can still list delegated task references and inspect recorded outcomes from native history

#### Scenario: Parent restarts without a child connection

- **WHEN** history names a formerly active child with no current connection
- **THEN** its known session reference and uncertain live state remain inspectable without relaunch or inferred success

### Requirement: Actionable operational failures

Unavailable dependencies, failed startup, and broken communication SHALL produce explicit diagnostics. A failed launch
SHALL NOT appear successfully running; partial launches SHALL identify any known owned pane or session. Shepard SHALL
NOT fall back to another execution mode, unrestricted agent, or alternate model. Failed outcome recording SHALL NOT be
acknowledged as accepted completion.

#### Scenario: Herdr fails after partial startup

- **WHEN** launch fails after a pane was created
- **THEN** the parent sees the failure and any known owned pane/session reference, not a running or completed task
