# configured-execution Specification

## Purpose

Let operators define reusable Pi agents with their chosen instructions, model, and native Pi tool configuration in both
direct delegation and workflow execution.

## Requirements

### Requirement: Installed agent definitions

The system SHALL discover agents at `~/.pi/agent/shepard/agents/<name>.json`, expanding `~` to the operator's home
directory. Each JSON object SHALL contain `name`, `description`, `model`, `tools`, and `instructions`. The name SHALL be
a kebab-case catalog key matching the filename stem; description and instructions SHALL be text, model SHALL identify
`provider/id`, and tools SHALL be an array of native Pi tool-selection entries.

#### Scenario: Discover an installed agent

- **WHEN** the operator installs a valid agent at `~/.pi/agent/shepard/agents/reviewer.json`
- **THEN** its catalog name is `reviewer` and its description is available to callers
- **AND** the definition supplies the instructions, model, and tool selection used for launches

#### Scenario: Discover a symlink-installed agent

- **WHEN** an installed agent file is a symbolic link to a valid definition accepted by named lookup
- **THEN** catalog enumeration includes that agent using the same definition validation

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

Pi SHALL own native tool selection/exclusion and normal reload behavior, including explicit lists and `-name` removals.
Children SHALL use that configuration plus Shepard's child protocol tools; an empty application list SHALL select only
protocol tools. Shepard SHALL NOT add a call guard or readiness-driven tool policy, including hiding/restoring
selections or saving loadouts. Nested calls, unknown tools, and later activation SHALL retain Pi's semantics.

#### Scenario: Initialization leaves native selection unchanged

- **WHEN** a configured child is waiting for the required delegation acknowledgement
- **THEN** Shepard leaves Pi's configured tool selection unchanged instead of clearing and later restoring it
- **AND** assignment dispatch follows [Initialize before task dispatch](#requirement-initialize-before-task-dispatch)

#### Scenario: Explicit application tool list

- **WHEN** an agent's `tools` selects `read` and `grep`
- **THEN** the child uses Pi's native explicit selection for those application tools alongside the child protocol tools

#### Scenario: Native tool removal

- **WHEN** an agent's `tools` uses Pi's `-write` selection syntax
- **THEN** the native selection removes `write` with the same semantics as an ordinary Pi session
- **AND** Shepard adds no separate rejection path for calls to unavailable tools

#### Scenario: Native-valid selection normalization

- **WHEN** an installed tool selection contains whitespace, comma-separated tokens or empty tokens accepted by Pi
- **THEN** adding Shepard's protocol tools preserves Pi's native interpretation of the application selection
- **AND** Shepard does not reject otherwise native-valid operator input or substitute another selection validator

### Requirement: Configured execution identity

Direct and workflow-launched children SHALL use the selected agent's instructions, model, and native tool configuration.
The parent SHALL be able to inspect the agent name, actual model, working directory, and native session reference used
by a child.

#### Scenario: Launch through two entry points

- **WHEN** the same installed agent is launched directly and through a workflow
- **THEN** both children use the same configured instructions, model, and native tool selection
- **AND** their execution identities can be inspected without reading full transcripts

### Requirement: Retained file instruction snapshots

Child launches SHALL store private file-based snapshots of configured instructions under Pi's sessions directory
(default `~/.pi/agent/sessions/`), in a directory named from the parent session file without `.jsonl`, or its native
session ID when no file exists. Once needed, snapshots SHALL remain until operator/session-artifact cleanup; IPC cleanup
SHALL NOT delete them. Pre-launch cleanup SHALL be permitted when no child needs the input.

#### Scenario: IPC teardown leaves launched instructions available

- **WHEN** a launched child's parent connection ends or its parent shuts down or reloads
- **THEN** the child's private instruction snapshot remains available for its native session, including reload
- **AND** its location is under the parent-session-named directory within Pi's sessions directory
- **AND** only operator or session-artifact cleanup removes it

#### Scenario: Parent has no native session file

- **WHEN** the parent has a native session ID but no session file
- **THEN** its instruction snapshots use that existing session ID as the directory name under Pi's sessions directory
- **AND** the same privacy and retention rules apply without inventing a parent session file

#### Scenario: Launch input is unused

- **WHEN** startup fails before any child needs its instruction snapshot
- **THEN** pre-launch cleanup can remove the unused snapshot without creating an ongoing cleanup obligation

### Requirement: Initialize before task dispatch

Required permission delegation SHALL be set before child extension factories run. Shepard SHALL dispatch only after
child session, native configuration, bridge and permission integration initialize with a current exact-session
delegation acknowledgement. Provider-reported readiness loss SHALL invalidate an earlier acknowledgement. Failure SHALL
report diagnostics and known references without dispatch or fallback. This is launch sequencing, not tool hiding or a
second tool-call gate.

#### Scenario: Permission integration cannot initialize

- **WHEN** a child pane opens but permission initialization fails
- **THEN** Shepard does not submit the assigned prompt
- **AND** the parent receives an initialization diagnostic and any known pane or session reference

#### Scenario: Early readiness is invalidated before native startup completes

- **WHEN** a child reports ready while native startup commands remain outstanding
- **AND** that connection disconnects or is superseded by an unready validated binding before those commands finish
- **THEN** the obsolete acknowledgement cannot establish successful initialization
- **AND** initialization resolves using current valid readiness or reports failure within the existing readiness bounds,
  rather than remaining indefinitely starting
- **AND** no assignment is dispatched through an unready connection
- **AND** native commands keep their own bounds and the readiness-only deadline remains after native startup, without a
  whole-launch deadline or process-termination guarantee

#### Scenario: Permission readiness changes on the same connection during startup

- **WHEN** a child acknowledges readiness while native startup commands remain outstanding
- **AND** its provider subsequently reports permission integration initializing or unavailable on the same validated,
  still-open connection
- **THEN** the earlier acknowledgement does not establish current initialization readiness
- **AND** initialization awaits current valid readiness or reports an actual initialization failure or expiration of the
  existing readiness bound, rather than prematurely attempting assignment using the obsolete acknowledgement
- **AND** native startup keeps its command bounds, followed by the existing readiness-only deadline
- **AND** Shepard consumes the provider-reported transition without owning the permission lifecycle

### Requirement: Explicit installation trust boundary

Documentation SHALL distinguish native tool configuration from OS isolation. Agent and workflow files, loaded
extensions, and permitted general-purpose execution tools SHALL be described as trusted capabilities, not as an
adversarial sandbox. Model-facing APIs SHALL provide no installation or permission-approval operation.

#### Scenario: Operator reads the trust boundary

- **WHEN** an operator follows the installation documentation
- **THEN** it describes the host authority of allowed execution tools and trusted code
- **AND** it does not claim that agent tool configuration or workflow schemas provide OS isolation
