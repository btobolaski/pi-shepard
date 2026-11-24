# Proposal

Change ID: `herdr-app-support` (the operator-selected identifier for Herdr Desktop support).

## Why

Shepard only recognizes parents in the Herdr TUI. An interactive Pi running in a Herdr Desktop terminal already has a
native place for its workers: core records each child terminal's parent, and Desktop groups those sub-agents under it.

## What Changes

- Select the launcher from the parent Pi environment, not from installed executables or the focused window. Prefer
  herdr-core when both managed identities are present.
- Start direct and workflow children as native core sub-agents, without creating Desktop tabs or stealing focus. Keep
  the existing no-focus, parent-workspace tab launch in the TUI.
- Use a single tagged `resource` in child task detail and history for both core terminals and TUI panes. Remove the
  redundant TUI pane fields. Keep the same Pi configuration, permissions, bridge, admission and explicit completion
  contracts.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `delegation`: host detection, placement and ownership of interactive children on both Herdr hosts.
- `configured-execution`: distinguish core's single bounded launch from TUI pane-start retries.

## Impact

The native adapter, resource tracking and task-detail validation, existing launch/control tests, and README need
updates. Core is an alternative local runtime dependency, not a requirement for TUI users. No new model-facing tool,
operator setting, or Desktop mod.
