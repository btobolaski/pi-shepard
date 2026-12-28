# workflows Specification

## Purpose

Let operators install reusable workflow contracts around agents, with constrained caller inputs and outputs and ordinary
JavaScript coordination rather than an engine-imposed development process.

## Requirements

### Requirement: Operator-installed trusted workflows

The system SHALL discover workflows at `~/.pi/agent/shepard/workflows/<name>/workflow.mjs`, with `~` expanded to the
operator's home directory and name a kebab-case catalog key. Workflows SHALL run as trusted host JavaScript using normal
Node module resolution, without a JavaScript sandbox. Model-facing invocation SHALL expose only an installed name and
its JSON arguments, not source, a module path, or installation parameters.

#### Scenario: Run an installed workflow

- **WHEN** a caller selects an installed workflow by name with its declared arguments
- **THEN** the system runs that installed implementation as trusted code
- **AND** documentation makes its host-process authority explicit

#### Scenario: Discover a symlink-installed workflow

- **WHEN** an installed workflow directory is a symbolic link accepted by named lookup
- **THEN** catalog enumeration includes it using the same module and contract validation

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

### Requirement: Validate caller inputs

Workflow arguments SHALL satisfy the installed input schema before its execution function is invoked. Only customization
allowed by that contract SHALL be accepted. Invalid arguments SHALL produce an actionable validation error without
launching child tasks.

#### Scenario: Input violates its contract

- **WHEN** a caller omits an argument required by the installed input schema
- **THEN** input validation rejects the request before workflow execution

#### Scenario: Operator exposes a parameter

- **WHEN** a caller supplies a value allowed by an operator-declared parameter
- **THEN** the workflow receives that value without the engine imposing additional development-methodology constraints

### Requirement: Validate workflow output

A workflow SHALL return a JSON-compatible result satisfying its output schema and SHALL have a schema-valid final
captured result before completion. Arrays with additional own properties that JSON persistence would discard SHALL be
rejected. Uncaught execution-function errors or rejections and non-JSON/schema-invalid results SHALL fail with
diagnostics; later mutation SHALL NOT rescue an initially invalid return.

#### Scenario: Array properties would be lost in JSON

- **WHEN** a returned array has additional own properties, including symbol keys, that JSON persistence would discard
- **THEN** it is rejected rather than accepted with those properties silently removed

#### Scenario: Later work cannot repair an initially invalid return

- **WHEN** the workflow returns an initially invalid result that outstanding work might populate later
- **THEN** the workflow fails rather than postponing initial validation to accept the later mutation

#### Scenario: Output violates the declared schema

- **WHEN** a workflow returns a result missing a required output field
- **THEN** the workflow is reported failed with the validation error
- **AND** the returned value is not presented as an accepted result

#### Scenario: Workflow execution rejects

- **WHEN** the workflow execution function rejects, including from an uncaught launch rejection
- **THEN** the invocation fails and its unfinished actual children follow the existing cancellation rules

### Requirement: Shared configured-agent execution

Workflow child launches SHALL use the same installed-agent validation, interactive Herdr runtime, native Pi tool
configuration, permission integration, and explicit completion path as direct launches. The child-launch interface SHALL
accept only an installed agent name, a prompt and an optional Pi session name, not execution-policy overrides.

#### Scenario: Workflow selects a restricted agent

- **WHEN** a workflow launches an installed read-only agent
- **THEN** its child has the same native Pi tool configuration as a direct launch of that agent
- **AND** the workflow receives the child's explicit text response or a non-successful task outcome

#### Scenario: Existing workflow omits the session name

- **WHEN** a step calls `ctx.run("first", {agent: "reviewer", prompt: "Check the tests"})`
- **THEN** the child starts with the Pi session name `reviewer`, not the step key or the prompt
- **AND** the workflow needs no change to its code or caller arguments

#### Scenario: Workflow supplies a session name

- **WHEN** two steps with distinct keys supply `name: "Review tests"` for the same installed agent
- **THEN** both children use `Review tests` as their Pi session name and return independent task outcomes
- **AND** reusing a step key is still invalid

### Requirement: Workflow execution context

`ctx` SHALL expose `signal` and `run(key: string, {agent: string, prompt: string, name?: string | undefined})`. Keys
SHALL be unique per invocation. Invalid or duplicate keys SHALL throw synchronously. For actual children, `run` SHALL
return a promise resolving to a terminal `{taskId, status, cause?, response?, error?}` outcome using delegation's
statuses/causes. Only completed children SHALL have a text response. The signal SHALL report cancellation, not
preemption of trusted code.

#### Scenario: Await a child result

- **WHEN** a workflow awaits `ctx.run` after a child task has been created
- **THEN** it receives that child's terminal outcome and can handle either its response or its non-successful status
- **AND** `initialName` appears in the child's task detail, not in the `ctx.run` outcome

#### Scenario: Workflow catches a rejected launch attempt

- **WHEN** a launch attempt fails before creating a child task and the workflow catches its `ctx.run` rejection
- **THEN** the workflow may return a schema-valid successful result after satisfying the normal completion requirements
- **AND** no child task outcome is fabricated for that rejected attempt

#### Scenario: Workflow ignores a rejected launch attempt

- **WHEN** a workflow ignores a `ctx.run` promise rejected before child task creation and otherwise returns a valid
  result
- **THEN** that rejected launch promise does not independently fail the invocation
- **AND** success still requires settled admission work and terminal outcomes for every actual child, including later
  admissions while outstanding work settles

#### Scenario: Workflow supplies an invalid name

- **WHEN** a step supplies `name: null` or `name: "   "`, directly or by inheritance
- **THEN** `ctx.run` rejects with a `name` error before creating a child task instead of using the default

### Requirement: Single and multistep coordination

A workflow SHALL be able to wrap one agent, await sequential steps, and launch independent steps concurrently. The
engine SHALL bound active children by the shared per-parent limit. Narrower parallelism and task dependencies SHALL
follow the workflow's control flow rather than a second engine limit or mandatory review pipeline.

#### Scenario: Single-agent structured contract

- **WHEN** a workflow wraps one agent and transforms its text response into a schema-valid result
- **THEN** that workflow completes without requiring parallelism or multiple stages

#### Scenario: Parallel work followed by aggregation

- **WHEN** a workflow launches independent children and awaits their outcomes before a dependent step
- **THEN** eligible children execute within the shared per-parent limit
- **AND** the dependent step receives their outcomes only after the workflow awaits them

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

### Requirement: No imposed quality policy

The engine SHALL enforce installed interface contracts and execution limits, not choose review agents, severity
thresholds, retries, or acceptance criteria on the operator's behalf. Handling a non-successful child outcome SHALL be
an explicit workflow decision; it SHALL NOT cause an implicit retry or model substitution. Workflow code SHALL own
child-response validation and any bounded corrective attempts.

#### Scenario: Workflow handles a child failure

- **WHEN** a workflow receives a failed child outcome and returns a schema-valid diagnostic report
- **THEN** that report can be the successful workflow result without an engine-imposed review gate
- **AND** the failed child is not automatically rerun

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

### Requirement: Workflow step admission and session name resolution

After key reservation, step-input access, validation and pre-creation launch failures SHALL reject the tracked admission
promise. They SHALL NOT throw synchronously, create a child or release the key. Input errors SHALL stop evaluation of
later properties. If name resolution is reached, `ctx.run` SHALL perform exactly one standard JavaScript property lookup
of `input.name`, including inherited values. Only a missing or `undefined` name SHALL default to the selected installed
agent key.

#### Scenario: Inherited getter computes a name

- **WHEN** an inherited `name` getter returns `"  Review tests  "` on its first read and a different value thereafter
- **THEN** the getter runs once and the child records and launches with `Review tests`

#### Scenario: Default follows the selected agent

- **WHEN** `name` is explicitly `undefined` and an agent getter would return different keys on successive reads
- **THEN** the same selected key determines both the installed definition and the child's `initialName`

#### Scenario: Invalid agent without a name

- **WHEN** a step omits `name` and requests an invalid agent key such as `-bad`
- **THEN** admission rejects with the agent diagnostic, not a session-name error

#### Scenario: Name getter throws

- **WHEN** a `name` getter throws during admission
- **THEN** `ctx.run` returns a rejected promise and the step key remains reserved
- **AND** catching or ignoring that rejection leaves the normal admission and child completion rules in force
