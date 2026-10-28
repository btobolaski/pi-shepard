# Spec Delta

## Purpose

Let operators define reusable Pi agents with their chosen instructions, model, and native Pi tool configuration in both
direct delegation and workflow execution.

## ADDED Requirements

### Requirement: Installed agent definitions

The system SHALL discover agents at `~/.pi/agent/shepard/agents/<name>.json`, expanding `~` to the operator's home
directory. Each JSON object SHALL contain `name`, `description`, `model`, `tools`, and `instructions`. The name SHALL be
a kebab-case catalog key matching the filename stem; description and instructions SHALL be text, model SHALL identify
`provider/id`, and tools SHALL be an array of native Pi tool-selection entries.

#### Scenario: Discover an installed agent

- **WHEN** the operator installs a valid agent at `~/.pi/agent/shepard/agents/reviewer.json`
- **THEN** its catalog name is `reviewer` and its description is available to callers
- **AND** the definition supplies the instructions, model, and tool selection used for launches

### Requirement: Installed execution settings

The system SHALL read `~/.pi/agent/shepard/settings.json`. Its `maxConcurrentChildren` setting SHALL be a positive
integer with default 8 when the file or setting is absent. The limit SHALL apply per parent session to direct and
workflow child tasks together. Invalid settings SHALL produce an actionable configuration error.

#### Scenario: Default child limit

- **WHEN** no execution settings file is installed
- **THEN** each parent uses a shared limit of eight active child assignments

#### Scenario: Invalid limit

- **WHEN** `maxConcurrentChildren` is zero or not an integer
- **THEN** the configuration error identifies the setting instead of starting an unbounded scheduler

### Requirement: Operator-owned launch configuration

Model-facing child launch parameters SHALL contain only an installed agent name and a text prompt. Agent definitions and
execution settings SHALL be operator-installed configuration, not additional launch parameters. Catalog discovery SHALL
ignore unrelated files and SHALL NOT migrate, delete, or overwrite existing operator data.

#### Scenario: Launch uses the installed definition

- **WHEN** a caller supplies the name `reviewer` and a task prompt
- **THEN** the runtime obtains execution configuration from the installed `reviewer` definition
- **AND** no model, instruction, or tool-policy override parameter is exposed by the launch tool

#### Scenario: Existing unrelated data

- **WHEN** the installation directory contains unrelated files or earlier per-launch directories
- **THEN** catalog discovery ignores those entries and leaves them untouched

### Requirement: Agent definition validation

Invalid JSON, missing required fields, incorrect field types, mismatched or duplicate names, and unavailable configured
models SHALL produce actionable errors. A failed definition or model initialization SHALL NOT silently substitute
another agent or model. Tool-selection expressions SHALL use Pi's native parsing and diagnostics.

#### Scenario: Missing tool configuration

- **WHEN** an agent definition omits `tools`
- **THEN** it is reported invalid with its path and missing field

#### Scenario: Unavailable model

- **WHEN** the configured model cannot be resolved or used with the operator's credentials
- **THEN** initialization fails with an actionable error and no automatic model fallback occurs

### Requirement: Native Pi tool configuration

The child SHALL use Pi's native tool-selection and exclusion semantics, including explicit tool lists and `-name`
removals, plus the documented Shepard child protocol tools. An empty application-tool list SHALL select only those
protocol tools. Shepard SHALL NOT add a tool-call authorization guard. Nested calls, unknown tools, and later tool
activation SHALL behave as they do in Pi with the same native configuration.

#### Scenario: Explicit application tool list

- **WHEN** an agent's `tools` selects `read` and `grep`
- **THEN** the child uses Pi's native explicit selection for those application tools alongside the child protocol tools

#### Scenario: Native tool removal

- **WHEN** an agent's `tools` uses Pi's `-write` selection syntax
- **THEN** the native selection removes `write` with the same semantics as an ordinary Pi session
- **AND** Shepard adds no separate rejection path for calls to unavailable tools

### Requirement: Configured execution identity

Direct and workflow-launched children SHALL use the selected agent's instructions, model, and native tool configuration.
The parent SHALL be able to inspect the agent name, actual model, working directory, and native session reference used
by a child.

#### Scenario: Launch through two entry points

- **WHEN** the same installed agent is launched directly and through a workflow
- **THEN** both children use the same configured instructions, model, and native tool selection
- **AND** their execution identities can be inspected without reading full transcripts

### Requirement: Initialize before task dispatch

Shepard SHALL dispatch an assigned prompt only after the child session, native configuration, parent communication, and
permission-system integration have initialized successfully. Initialization failure SHALL be reported to the parent
without dispatching the assignment or falling back to another execution mode. This is launch sequencing, not a second
tool-call gate.

#### Scenario: Permission integration cannot initialize

- **WHEN** a child pane opens but permission initialization fails
- **THEN** Shepard does not submit the assigned prompt
- **AND** the parent receives an initialization diagnostic and any known pane or session reference

### Requirement: Explicit installation trust boundary

Documentation SHALL distinguish native tool configuration from OS isolation. Agent and workflow files, loaded
extensions, and permitted general-purpose execution tools SHALL be described as trusted capabilities, not as an
adversarial sandbox. Model-facing APIs SHALL provide no installation or permission-approval operation.

#### Scenario: Operator reads the trust boundary

- **WHEN** an operator follows the installation documentation
- **THEN** it describes the host authority of allowed execution tools and trusted code
- **AND** it does not claim that agent tool configuration or workflow schemas provide OS isolation
