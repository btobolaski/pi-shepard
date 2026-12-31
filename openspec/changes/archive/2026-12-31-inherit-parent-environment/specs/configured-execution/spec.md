# Spec Delta

## ADDED Requirements

### Requirement: Inherit the parent environment on core

At each local core launch, Shepard SHALL supply the parent Pi process’s current exports as `terminal.run` environment
overrides for direct and workflow children, subject to **Preserve core child identity**. Ordinary parent values,
including empty strings, SHALL override core defaults. Core-only values MAY remain. Shepard SHALL NOT compensate for
core’s native environment adjustments, re-enter a shell or add this forwarding to Herdr TUI launches.

#### Scenario: Start a child from a development shell

- **WHEN** both the project and system directories contain an executable with the same name and the parent’s `PATH`
  lists the project directory first
- **AND** the parent exports `NIX_CFLAGS_COMPILE` and a project-specific value with spaces and an equals sign
- **THEN** Shepard sends all three values unchanged, preserving the exact `PATH` order
- **AND** the direct core child receives those values and resolves the project executable before the system version

#### Scenario: Core sets the working directory

- **WHEN** the parent exports a `PWD` different from the requested working directory
- **THEN** Shepard sends the exported `PWD` in `env` and the requested directory in `cwd` without changing either
- **AND** core sets the child’s `PWD` from `cwd` after merging the overrides

#### Scenario: Launch a queued workflow child without Nix

- **WHEN** a workflow child waits for admission and the parent Pi process changes a custom export to an empty string
  before launch, with no Nix or direnv markers set
- **THEN** Shepard sends the empty string at launch rather than the previous value or an omitted key
- **AND** the empty value takes precedence over a nonempty core default

#### Scenario: Launch on the TUI

- **WHEN** the same parent exports are present on a TUI-only launch
- **THEN** Shepard does not add them to the tab or agent commands

### Requirement: Preserve core child identity

Shepard SHALL leave Herdr terminal identity to core and Pi session identity to the child. It SHALL omit the parent’s
Herdr terminal and pane context, core-managed terminal identity and resume values, and Pi session, scratchpad and active
model metadata from the overrides. This exclusion does not extend to other multiplexers. The child’s own
`SHEPARD_BINDING` and `PI_PERMISSION_DELEGATION_REQUIRED=1` SHALL replace any corresponding parent values.

#### Scenario: Parent carries conflicting launch state

- **WHEN** an initialized core parent has TUI identifiers and Pi session metadata, and its environment acquires a stale
  binding and conflicting permission marker before child launch
- **THEN** the child has its own core terminal and assigned Pi session, not the parent’s identifiers
- **AND** the correct child binding and required permission marker are present before extension initialization
- **AND** ordinary Pi configuration such as `PI_CODING_AGENT_DIR` still passes through

### Requirement: Protect inherited launch data

Shepard SHALL document that core and its children receive exported credentials and that core persists the overrides,
including those credentials, in its private terminal state. Shepard SHALL NOT serialize the inherited environment into
command arguments, task history, inspection output or launch diagnostics.

#### Scenario: Core echoes a failed request

- **WHEN** a core launch includes an exported credential and the native error echoes the request
- **THEN** Shepard reports the launch failure without exposing that credential in the error, its cause or task records
- **AND** neither the launcher nor Pi receives the credential as a command argument
