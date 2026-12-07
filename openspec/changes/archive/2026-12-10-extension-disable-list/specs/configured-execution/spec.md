# Spec Delta

## MODIFIED Requirements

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

## ADDED Requirements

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
