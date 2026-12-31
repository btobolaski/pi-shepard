# configured-execution Specification

## Purpose

Let operators define reusable Pi agents with their chosen instructions, model, and native Pi tool configuration in both
direct delegation and workflow execution.

## Requirements

### Requirement: Single core sub-agent launch

For core, Shepard SHALL make one background launch bounded to 35 seconds with the same interactive Pi configuration,
binding and required permission delegation as a TUI child. It SHALL NOT submit the assignment as a command-line task,
retry an ambiguous launch, or treat core notifications, exit or idle as task completion. The existing readiness-only
wait SHALL follow native startup.

#### Scenario: Successful core launch

- **WHEN** core starts the child
- **THEN** Shepard claims its terminal address and waits for current exact-session bridge and permission readiness
  before dispatching the assignment once

#### Scenario: An operator template is also named pi

- **WHEN** Shepard launches a core child with an operator template named `pi` available
- **THEN** the intended Pi executable receives its startup flags as process arguments, not as first-message text
- **AND** the assignment is absent from argv and is dispatched only through the bridge after exact-session permission
  and bridge readiness

#### Scenario: Native failure or missing address

- **WHEN** core launch fails, times out or returns no usable child address
- **THEN** startup reports failure with known references but does not dispatch, repeat launch, create a tab or close an
  unidentified terminal

#### Scenario: Retirement races with core launch

- **WHEN** a core launch has already been handed off and the parent retires before it returns
- **THEN** the bounded call is joined and any returned owned address remains available in diagnostics, without dispatch
  or automatic close

### Requirement: Installed agent definitions

The system SHALL discover agents at `~/.pi/agent/shepard/agents/<name>.json`, expanding `~` to the operator's home
directory. Each JSON object SHALL contain `name`, `description`, `model`, `tools`, and `instructions`. The name SHALL be
a kebab-case catalog key matching the filename stem; description and instructions SHALL be text, model SHALL identify
`provider/id`, and tools SHALL be an array of native Pi tool-selection entries. `disabledExtensions` SHALL be optional.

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

- **WHEN** a child resource opens (TUI pane or core terminal) but permission initialization fails
- **THEN** Shepard does not submit the assigned prompt
- **AND** the parent receives an initialization diagnostic and any known resource or session reference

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

### Requirement: Retry rejected native starts in the owned pane

For TUI-hosted direct and workflow children, Shepard SHALL retry only a structured native `agent_pane_busy` rejection
while the assignment remains starting and uncancelled. Attempts SHALL reuse the already-owned root pane and unchanged
launch identity/configuration. Other or unclassifiable failures SHALL NOT be retried. This SHALL NOT replay a task
outcome, assignment, or message handoff.

#### Scenario: Shell initialization temporarily owns the foreground

- **WHEN** the new tab's shell is initializing and Herdr rejects agent start with `agent_pane_busy`
- **THEN** the child remains starting and Shepard retries the same start after a bounded delay while its startup budget
  and cancellation state permit
- **AND** it creates no replacement tab and preserves the existing pane ownership, session ID, model, instructions, and
  tool configuration

#### Scenario: A retried start succeeds

- **WHEN** Herdr accepts a subsequent start attempt in the owned pane
- **THEN** Shepard stops retrying and continues the existing initialization handshake
- **AND** it submits the assignment only after current exact-session readiness, without another start or assignment
  replay

#### Scenario: Direct and workflow launches share busy handling

- **WHEN** an admitted direct child and workflow child each encounter rejected busy starts
- **THEN** each uses the same retry rules with its own pane, identity, and startup budget
- **AND** neither creates extra child assignments or changes shared admission accounting

#### Scenario: Failure does not establish a rejected busy start

- **WHEN** startup fails with another native error, invalid or missing error JSON, plain text mentioning busy, transport
  failure, a subprocess timeout, or signal termination
- **THEN** Shepard reports the failure without another start attempt
- **AND** it does not assume Pi was never launched after an ambiguous failure

#### Scenario: Tab creation fails

- **WHEN** tab creation fails or does not return a valid root pane reference
- **THEN** this retry policy does not repeat tab creation or fall back to another pane layout

### Requirement: Shared native start budget

TUI agent start SHALL have one 35-second command budget covering all attempts and retry delays, beginning with the first
attempt. Each subprocess attempt SHALL be bounded by the remaining budget, which SHALL NOT reset on busy errors. Tab
creation SHALL retain its separate command bound; the existing 30-second session/bridge/permission readiness wait SHALL
begin only after native startup succeeds.

#### Scenario: Busy responses exhaust the budget

- **WHEN** rejected busy attempts and delays consume the agent-start budget
- **THEN** Shepard starts no further attempt and reports startup budget exhaustion with the last busy cause and known
  pane/session references
- **AND** the task fails unless an earlier terminal outcome is already immutable, and the owned pane is not
  automatically closed

#### Scenario: An attempt starts with only part of the budget remaining

- **WHEN** a retry is eligible before the budget expires
- **THEN** its subprocess receives only the remaining positive command timeout, not a fresh 35 seconds
- **AND** a resulting timeout is not retried even if that attempt may already have started Pi

#### Scenario: Delay or scheduling reaches the deadline

- **WHEN** the retry delay settles or execution resumes at or after the shared deadline
- **THEN** no further start subprocess is handed off
- **AND** an exhausted or sub-millisecond remaining budget cannot become a zero timeout that disables the subprocess
  bound

#### Scenario: Native startup is followed by independent initialization

- **WHEN** a busy start eventually succeeds within its command budget
- **THEN** the existing 30-second readiness-only wait starts afterward rather than being consumed by tab creation or
  busy retries
- **AND** existing references to native-command bounds mean tab creation's separate allowance and agent start's one
  shared retry budget, not a fresh allowance for each start attempt
- **AND** no new whole-launch deadline, permission policy, or process-termination guarantee is introduced

### Requirement: Cancel pending native start retries

On the TUI, cancellation or parent retirement SHALL prevent further native start attempts and release any pending retry
delay. A command already handed off SHALL remain owned and joined under its remaining command bound, without promising
its cancellation or Pi termination. Known pane/session references and the first terminal outcome SHALL be preserved;
explicit close SHALL remain pane-scoped.

#### Scenario: Cancel during the retry delay

- **WHEN** stop, interrupt, close, workflow cancellation, or parent retirement cancels a starting child while it awaits
  another attempt
- **THEN** the delay releases without handing off another start
- **AND** existing cancellation, ownership, diagnostics, and explicit close rules apply rather than recording a new
  startup timeout

#### Scenario: Cancellation precedes a busy result from an in-flight command

- **WHEN** cancellation occurs while a start command is outstanding and that command later reports busy
- **THEN** Shepard joins the outstanding command but schedules no retry
- **AND** it retains the existing terminal outcome and known pane/session references without claiming process
  termination

#### Scenario: Cancel before the first start attempt

- **WHEN** cancellation or retirement is observed after a pane is acquired but before the first start is handed off
- **THEN** the pane is claimed and its reference is preserved, but no start attempt is issued
- **AND** no automatic pane closure is added

### Requirement: Per-agent extension exclusions

An installed agent definition SHALL accept an optional `disabledExtensions` array of nonblank strings. An omitted or
empty list SHALL preserve ordinary Pi extension discovery. Any nonempty list SHALL select a snapshot of enabled user
extensions and built-ins, even if nothing matches. The list SHALL apply only to this agent’s direct and workflow
launches on core and TUI, with no shared setting or caller-supplied override.

#### Scenario: Exclude a pinned GitHub package

- **WHEN** the reviewer lists `btobolaski/pi-ask-user` and its user installation is
  `git:github.com/btobolaski/pi-ask-user@mine-0.17`
- **THEN** Pi does not load the ask-user extension in the reviewer: its factory does not run and it contributes neither
  hooks nor `ask_user`
- **AND** the parent and an agent without the list still load the extension under their normal configuration

#### Scenario: Match extension identities, not tool names

- **WHEN** an entry equals a configured package source, an absolute resolved extension entry path, or a `builtin:<name>`
  ID
- **THEN** it excludes respectively that source’s extension entries, that entry point, or that built-in, except for
  Shepard’s required protocol entry; similarly named resources remain eligible
- **AND** `owner/repo` matches that GitHub repository regardless of its Git ref, not a repository at another host;
  duplicate selectors have the same effect as a single selector

#### Scenario: Equivalent GitHub shorthand targets

- **WHEN** the selector is `org/repo`
- **THEN** it matches both `ssh://git@github.com./org/repo.git` and `ssh://git@ssh.github.com:443/org/%72epo.git`: a
  trailing DNS root dot on a recognized GitHub hostname and percent-encoding of unreserved characters in the repository
  path do not change repository identity
- **AND** it does not match `ssh://git@github.com/org%2Frepo.git` or `ssh://git@github.com.example/org/repo.git`;
  encoded separators are not path boundaries, and lookalike hosts are not GitHub

#### Scenario: Exact package sources stay exact

- **WHEN** an exact package-source selector and a configured source differ only by a spelling equivalent for GitHub
  shorthand
- **THEN** the exact selector does not match; adding an unrelated `owner/repo` selector does not change which sources
  the exact selector matches

#### Scenario: Identify a selector without exposing credentials

- **WHEN** the parent receives an unmatched or required-entry notice
- **THEN** the notice identifies the configured selector and the reason without exposing credentials. The agent name,
  zero-based index in `disabledExtensions`, and reason (unmatched or required) suffice; neither literal selector text
  nor particular wording is required

#### Scenario: No selector matches

- **WHEN** Pi returns an inventory, a nonempty list matches no entry, and the trusted project supplies an extension
- **THEN** the parent receives a nonfatal, credential-safe unmatched notice for the configured selector; the child still
  uses the snapshot of user extensions and built-ins without the project extension

#### Scenario: Some selectors match

- **WHEN** Pi returns an inventory and an agent lists an eligible optional extension and a selector that matches no
  entry
- **THEN** the child excludes the matching extension and the parent receives a nonfatal, credential-safe notice
  identifying the configured selector that was unmatched

#### Scenario: Invalid list

- **WHEN** the field is null, is not an array, or contains a non-string or blank entry
- **THEN** the definition is invalid and the diagnostic identifies the agent file and `disabledExtensions`

### Requirement: Child extension launch snapshot

For a nonempty list, Shepard SHALL select enabled user extension entry points and built-ins, minus exclusions, and
retain its required protocol entry exactly once. Shepard SHALL NOT apply project extension configuration to this
selection or mutate parent or shared settings. Selection governs which extension factories run, not Pi’s package
resolution, installation or discovery of non-extension resources.

#### Scenario: Project-only extension factories do not run

- **WHEN** the agent excludes one package and Pi also has a different enabled user extension, an enabled built-in, a
  user-disabled entry, and a project-only extension
- **THEN** the other user extension and built-in remain eligible under Pi’s native loading rules, and neither the
  disabled entry nor the project-only extension is loaded
- **AND** the project-only extension’s factory does not run in the child; Pi may still resolve or install configured
  packages and discover resources such as skills from those packages
- **AND** native tool selection is unchanged

#### Scenario: A trusted project disables a user-enabled built-in

- **WHEN** the user enables `builtin:mcp`, a trusted project disables it, and the agent excludes an unrelated extension
- **THEN** `builtin:mcp` remains eligible in that agent’s snapshot
- **AND** in the same project, an agent with `disabledExtensions` omitted or set to `[]` uses native discovery and
  honors the project override, so the built-in is not selected

#### Scenario: A selector matches Shepard’s required entry

- **WHEN** a selector matches the Shepard protocol entry, whether explicitly supplied or also discovered
- **THEN** the child retains that entry exactly once and the parent receives a nonfatal notice identifying the
  configured selector without exposing credentials and explaining that the entry is required
- **AND** the selector is not reported as unmatched; any other optional entries it matches are excluded

#### Scenario: Change membership after launch

- **WHEN** the operator adds a user extension after the child starts, or edits that agent’s disable list
- **THEN** `/reload` uses the launched child’s original entry-point selection; the next launch resolves the updated
  configuration

#### Scenario: The permission provider is excluded

- **WHEN** a selector excludes the permission provider’s extension entry
- **THEN** Shepard does not add the provider back; if the launched child cannot establish exact-session permission
  readiness, the existing initialization gate reports failure without dispatching the assignment or retrying unfiltered

### Requirement: Resolve the snapshot before native launch

For a nonempty disable list, Shepard SHALL obtain the built-in inventory and filter the inventory Pi resolves. Failure
to obtain the built-in inventory, a reported user-settings load error, or a resolution error SHALL stop the launch
before any native launch command, not count as an unmatched selector. Shepard SHALL NOT independently check whether
configured packages were installed.

#### Scenario: User settings fail to load

- **WHEN** Pi reports that the user settings for a snapshot launch could not be read or parsed
- **THEN** Shepard reports the settings error before native launch instead of selecting extensions from fallback
  defaults

#### Scenario: The built-in inventory is unavailable

- **WHEN** an opted-in launch cannot read the SDK’s built-in registry
- **THEN** Shepard reports the cause before native launch and does not fall back to native discovery
- **AND** ordinary launches with an omitted or empty list do not consult the registry for a Shepard snapshot

#### Scenario: The package intended for exclusion fails resolution

- **WHEN** Pi reports a resolution error for a configured package named in the agent’s disable list
- **THEN** Shepard reports the cause and does not launch the child; it does not downgrade the error to a warning or
  retry with native discovery

#### Scenario: Pi skips a missing source offline

- **WHEN** Pi skips a missing source offline and successfully returns an inventory, and a selector for that source
  matches no returned entry
- **THEN** Shepard gives the parent the same nonfatal, credential-safe unmatched notice and proceeds to launch with the
  filtered inventory; it does not turn the skipped source into an installation error

### Requirement: Active host compatibility

Operator setup instructions SHALL identify the same-distribution prerequisite for the SDK and the selected Herdr host’s
Pi executable. Shepard SHALL NOT require the other host to be installed or verified or introduce a runtime version
handshake.

#### Scenario: Only one host is available

- **WHEN** an operator follows the snapshot setup instructions on a core-only or TUI-only installation
- **THEN** the instructions tell them to verify the SDK against that host’s Pi distribution without installing or
  checking the other host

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
