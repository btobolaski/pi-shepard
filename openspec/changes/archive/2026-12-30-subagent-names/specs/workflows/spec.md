# Spec Delta

## MODIFIED Requirements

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

## ADDED Requirements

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
