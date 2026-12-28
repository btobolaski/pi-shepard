# Spec Delta

## MODIFIED Requirements

### Requirement: Operator-owned launch configuration

Model-facing child launch parameters SHALL contain only the installed agent key, Pi session name and text prompt. Agent
definitions and execution settings SHALL be operator-installed configuration, not additional launch parameters. Catalog
discovery SHALL ignore unrelated files and SHALL NOT migrate, delete, or overwrite existing operator data.

#### Scenario: Launch uses the installed definition

- **WHEN** a caller supplies `agent: "reviewer"`, `name: "Check docs"` and a task prompt
- **THEN** the runtime obtains execution configuration from the installed `reviewer` definition
- **AND** no model, instruction, or tool-policy override parameter is exposed by the launch tool

#### Scenario: Existing unrelated data

- **WHEN** the installation directory contains unrelated files or earlier per-launch directories
- **THEN** catalog discovery ignores those entries and leaves them untouched

## ADDED Requirements

### Requirement: Initial Pi session name

At startup, Shepard SHALL set each direct and workflow child's native Pi session name to its accepted `initialName`,
including after queuing or retry. This SHALL be the trimmed supplied name or, for a missing or `undefined` workflow
name, the selected installed agent key. Names MAY repeat. Shepard SHALL NOT use them as identifiers, rename Herdr
resources or reapply names on reload.

#### Scenario: Same name on two live children

- **WHEN** a direct child and a workflow child both start with `name: "  Check parser tests  "`
- **THEN** each Pi session is named `Check parser tests` without any suffix
- **AND** the children have distinct task IDs and session IDs, and controls still target the selected task

#### Scenario: Name reaches Pi without changing Herdr identity

- **WHEN** herdr-core or the Herdr TUI successfully starts a direct child and a queued workflow child with different
  names
- **THEN** Pi parses each child's own initial name and session ID
- **AND** neither the core terminal name nor the TUI agent identifier is set from the session name
- **AND** the launcher passes no assignment text in its arguments and dispatches each assignment through the bridge only
  after startup and current readiness

#### Scenario: Operator renames a session

- **WHEN** the operator renames a child in Pi and reloads the same session
- **THEN** Shepard does not overwrite the operator's choice with the initial name

### Requirement: Validate supplied session names

A supplied session name SHALL be a well-formed Unicode string. Shepard SHALL reject control characters and line breaks
before trimming whitespace, then reject empty or `-`-prefixed results. Invalid names SHALL produce a `name` diagnostic
before child task creation. For direct calls, this contract covers JSON arguments, not stateful getters supplied by
other Pi extensions. Shepard SHALL reject non-string `name` values in that JSON before Pi argument coercion.

#### Scenario: Reject unsafe launch values

- **WHEN** a direct launch or workflow step supplies a name containing a line break, a terminal escape character or a
  value such as `--offline` after trimming
- **THEN** the launch fails with a `name` diagnostic and starts no child

#### Scenario: Reject malformed Unicode

- **WHEN** a direct or workflow name contains an unpaired high or low UTF-16 surrogate
- **THEN** Shepard rejects it before recording or starting a child rather than replacing the invalid code unit

#### Scenario: Preserve valid Unicode

- **WHEN** a session name contains a supplementary character or a literal replacement character (U+FFFD)
- **THEN** the recorded initial name and Pi launch value preserve those characters unchanged
