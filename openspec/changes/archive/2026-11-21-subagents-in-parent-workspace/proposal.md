# Proposal

## Why

Acceptance testing found that child tabs open in whichever Herdr workspace is visible instead of the workspace hosting
the parent Pi session. Delegation must keep children with their parent even when the operator is viewing another
workspace.

## What Changes

- Create every direct and workflow child tab in the parent session's existing Herdr workspace, using native workspace
  targeting rather than Herdr's default destination.
- Require the parent's `HERDR_WORKSPACE_ID` alongside the existing managed-parent identity. As selected by the operator,
  fail explicitly before tab creation when it is missing; do not fall back to the visible workspace or add a lookup.
- Preserve separate child tabs, the parent's cwd, `--no-focus`, pane ownership, startup/cancellation behavior, and
  native Pi interaction.
- Extend existing regression tests and startup documentation for parent-workspace targeting and missing workspace
  identity.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `delegation`: Require interactive child tabs to use their parent session's workspace regardless of the workspace in
  view, and reject launches lacking parent workspace identity. Narrow the existing workspace-grouping exclusion only
  enough to require this placement; broader workspace/sidebar organization stays outside Shepard's responsibilities.

## Impact

- `src/herdr.ts`: Capture parent workspace identity, extend managed-parent validation, and pass native `--workspace` on
  the shared tab-creation command.
- `src/runtime.ts`: For admitted children, check parent identity before allocating the bridge listener. Report failure
  on the accepted task rather than failing parent initialization.
- `test/integration.test.ts`: Extend existing command-contract and validation coverage.
- `test/runtime.test.ts` and `test/contracts.test.ts`: Supply workspace identity to existing real-adapter fixtures.
  Cover diagnostic ordering in the runtime suite without weakening lifecycle or startup assertions.
- `README.md`: Document the workspace environment precondition, native command surface, and parent-workspace placement.
- No new dependencies, public tool or workflow API, persistent workspace records, or migration of existing tabs.
  Admission, task history, permission integration, pane ownership, and pane-scoped close remain unchanged.
