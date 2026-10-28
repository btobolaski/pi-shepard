# Spec Delta

## Purpose

Let operators install reusable workflow contracts around agents, with constrained caller inputs and outputs and ordinary
JavaScript coordination rather than an engine-imposed development process.

## ADDED Requirements

### Requirement: Operator-installed trusted workflows

The system SHALL discover workflows at `~/.pi/agent/shepard/workflows/<name>/workflow.mjs`, with `~` expanded to the
operator's home directory and name a kebab-case catalog key. Workflows SHALL run as trusted host JavaScript using normal
Node module resolution, without a JavaScript sandbox. Model-facing invocation SHALL expose only an installed name and
its JSON arguments, not source, a module path, or installation parameters.

#### Scenario: Run an installed workflow

- **WHEN** a caller selects an installed workflow by name with its declared arguments
- **THEN** the system runs that installed implementation as trusted code
- **AND** documentation makes its host-process authority explicit

### Requirement: Discoverable workflow contracts

An installed `workflow.mjs` SHALL export text `description`, `inputSchema`, `outputSchema`, and a default execution
function receiving `(ctx, args)`. Both schemas SHALL use JSON Schema Draft-07 with local references only; unsupported
remote references and asynchronous schemas SHALL be invalid. The catalog SHALL expose name, description, and schemas.
Missing or invalid exports SHALL be diagnosed rather than executed without constraints.

#### Scenario: Missing output contract

- **WHEN** an installed workflow omits its output schema
- **THEN** it is reported as invalid and cannot execute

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

A workflow SHALL produce a JSON-compatible result satisfying its installed output schema before being reported
completed. Uncaught execution errors, non-JSON results, and schema-invalid results SHALL produce a failed workflow
outcome with an explanatory diagnostic, not a successful unconstrained result.

#### Scenario: Output violates the declared schema

- **WHEN** a workflow returns a result missing a required output field
- **THEN** the workflow is reported failed with the validation error
- **AND** the returned value is not presented as an accepted result

### Requirement: Shared configured-agent execution

Workflow child launches SHALL use the same installed-agent validation, interactive Herdr runtime, native Pi tool
configuration, permission integration, and explicit completion path as direct launches. The child-launch interface SHALL
accept only an installed agent name and prompt, not execution-policy overrides.

#### Scenario: Workflow selects a restricted agent

- **WHEN** a workflow launches an installed read-only agent
- **THEN** its child has the same native Pi tool configuration as a direct launch of that agent
- **AND** the workflow receives the child's explicit text response or a non-successful task outcome

### Requirement: Workflow execution context

The context SHALL expose `signal` and `run(key: string, {agent: string, prompt: string})`. Step keys SHALL be unique
within an invocation. `run` SHALL return a promise resolving at the child's terminal outcome with
`{taskId, status, cause?, response?, error?}`, using delegation's status and cause definitions; only completed children
SHALL have a text response. The signal SHALL report workflow cancellation without promising preemption of trusted code.

#### Scenario: Await a child result

- **WHEN** a workflow awaits `ctx.run` for an installed agent and prompt
- **THEN** it receives that child's terminal outcome and can handle either its response or its non-successful status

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

The parent SHALL receive a workflow reference without waiting for it to finish and SHALL be able to inspect and wait for
its outcome and child references. A workflow SHALL NOT report completion while its child tasks remain unfinished.
Stopping or failing a workflow SHALL cancel its queued and unfinished tasks without requiring completed child panes to
close.

#### Scenario: Stop while launches are queued

- **WHEN** the parent stops a workflow with active and queued children
- **THEN** unfinished active children are asked to abort and queued children do not launch
- **AND** the workflow reports stopped, not completed

#### Scenario: Workflow returns with children outstanding

- **WHEN** a workflow execution function returns while its launched child tasks are unfinished
- **THEN** the workflow is not reported completed until those tasks settle

### Requirement: No imposed quality policy

The engine SHALL enforce installed interface contracts and execution limits, not choose review agents, severity
thresholds, retries, or acceptance criteria on the operator's behalf. Handling a non-successful child outcome SHALL be
an explicit workflow decision; it SHALL NOT cause an implicit retry or model substitution.

#### Scenario: Workflow handles a child failure

- **WHEN** a workflow receives a failed child outcome and returns a schema-valid diagnostic report
- **THEN** that report can be the successful workflow result without an engine-imposed review gate
- **AND** the failed child is not automatically rerun
