# Spec Delta

## ADDED Requirements

### Requirement: Workflow notifications follow task ownership

Shepard SHALL keep workflow child outcomes available to the workflow and to authorized parent reads without sending
parent notifications for those terminal transitions. Blocking questions SHALL still request a parent turn and release a
matching wait. Progress SHALL remain a next-turn notification. Direct child terminal outcomes SHALL still request a
parent turn.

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

- **WHEN** a directly started child completes while the parent is running a workflow
- **THEN** its completion still requests a parent follow-up independently of the workflow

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

## MODIFIED Requirements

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
