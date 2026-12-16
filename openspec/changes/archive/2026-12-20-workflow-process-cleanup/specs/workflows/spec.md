# Spec Delta

## MODIFIED Requirements

### Requirement: Discoverable workflow contracts

`workflow.mjs` SHALL export text `description`, `inputSchema`, `outputSchema` and a default `(ctx, args)` function. The
optional `retainChildren` export SHALL be boolean. Schemas SHALL be non-async Draft-07 with local references only.
Loading SHALL reject unsupported format constraints in schema locations, including local targets in any container, not
in literal data or property names. The catalog SHALL expose name/description/schemas; invalid exports SHALL be
diagnosed, not executed.

#### Scenario: Missing output contract

- **WHEN** an installed workflow omits its output schema
- **THEN** it is reported as invalid and cannot execute

#### Scenario: Unsupported format through a local reference

- **WHEN** an input or output schema uses an unsupported format directly or through a local reference to `$defs` or
  another permitted reference-target location
- **THEN** workflow definition loading rejects the constraint in every case
- **AND** the same Draft-07, local-reference and non-async restrictions apply to referenced subschemas, without new
  format implementations or dialect support

#### Scenario: Literal data is not schema syntax

- **WHEN** `const`, `enum` or default values contain schema-like keys, or a property name matches a schema keyword
- **THEN** those data values and property names alone do not cause unsupported-constraint rejection
- **AND** actual schema constraints, including those reached through local references, remain subject to the policy

#### Scenario: Optional boolean retention export

- **WHEN** discovery or named lookup loads an otherwise valid `workflow.mjs`
- **THEN** it SHALL accept omission of the optional `retainChildren` export or either boolean value
- **AND** it SHALL NOT add a retention parameter to the caller's schema

#### Scenario: Reject a malformed retention setting

- **WHEN** an installed workflow exports a non-boolean `retainChildren`
- **THEN** catalog discovery diagnoses the invalid export and named invocation fails before execution or child launch

### Requirement: Workflow lifecycle and cancellation

The parent SHALL receive a workflow reference before completion for inspect/wait under delegation's visibility rules.
Successful completion SHALL settle admission work and require terminal outcomes for every actual child, including
admissions during draining. Stop/failure SHALL cancel queued work and request native abort/question cancellation for
unfinished descendants under delegation's rules. Navigation retaining the reference SHALL preserve coordination.
Completion SHALL NOT await cleanup.

#### Scenario: Stop while launches are queued

- **WHEN** the parent stops a workflow with active and queued children
- **THEN** unfinished active children are asked to abort and queued children do not launch
- **AND** the workflow reports stopped, not completed
- **AND** unobserved cancellation of a launched child remains pending with unknown activity, not a confirmed stopped
  child outcome

#### Scenario: Workflow returns with children outstanding

- **WHEN** a workflow execution function returns while admission work or actual child tasks remain outstanding
- **THEN** successful completion waits for admission work to settle and every actual child to have a terminal outcome
- **AND** any children admitted while that outstanding work settles are also accounted for before completion
- **AND** only the valid final captured result is accepted
- **AND** an individual child's completion does not start automatic cleanup before the workflow result is recorded

#### Scenario: Live workflow survives reference navigation

- **WHEN** the selected branch retains a live workflow's reference, including through older history
- **THEN** the same controller, admitted children and draining work continue without coordinator_lost recovery
- **AND** reply/control/step continuations follow delegation's current-branch publication and admission rules, without
  losing ownership of operations already handed to Pi

#### Scenario: A review reports failing findings

- **WHEN** the workflow records a schema-valid result with verdict `FAIL` and has not opted out
- **THEN** the parent can read the completed result without waiting for shutdown
- **AND** Shepard starts cleanup exactly as for a `PASS` report, without interpreting either verdict

#### Scenario: The invocation does not complete successfully

- **WHEN** the workflow stops, throws, returns invalid output or cannot record its successful result
- **THEN** Shepard does not start automatic cleanup, including for children that completed earlier
- **AND** the existing cancellation and diagnostic rules still apply

## ADDED Requirements

### Requirement: Workflow child retention policy

When the installed workflow omits `retainChildren` or sets it to `false`, Shepard SHALL start graceful cleanup of this
invocation's dispatched children under delegation's rules only after recording a successful workflow result. `true`
SHALL retain their sessions for live follow-up. This choice SHALL NOT change caller inputs, direct assignments,
notifications or the workflow's output contract.

#### Scenario: Default cleanup covers only this invocation

- **WHEN** a workflow without `retainChildren` completes while direct agents and another workflow have open sessions
- **THEN** cleanup targets only its own dispatched children with open resources, including steps admitted during
  draining
- **AND** it includes a dispatched child whose failure the workflow handled in its valid result
- **AND** it does not require a visible child reference for internal cleanup or publish hidden child facts
- **AND** it leaves undispatched startup failures, already closed resources and unrelated sessions alone

#### Scenario: Keep sessions for live follow-up

- **WHEN** a workflow exporting `retainChildren = true` completes
- **THEN** Shepard does not request shutdown or native closure for those sessions
- **AND** a connected child can receive guidance and send post-task messages without changing its recorded outcome
