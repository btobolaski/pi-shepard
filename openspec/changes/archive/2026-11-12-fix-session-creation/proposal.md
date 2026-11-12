# Proposal

## Why

Acceptance testing confirmed that parallel launches split the parent's Herdr tab until some child panes collapsed to a
single horizontal line, preventing human inspection of their activity. This defeats Shepard's core inspection function
and also makes permission approvals inaccessible, blocking supervised direct and workflow execution. Here, the
operator-supplied name `fix-session-creation` refers to child placement in Herdr, not changes to Pi's native session
identity.

## What Changes

- Launch each admitted child in the root pane of its own new Herdr tab instead of splitting the parent's tab.
- Preserve launch focus, the parent's cwd, interactive Pi, exact-session permission initialization, and the existing
  pane-ownership and explicit-close behavior.
- Require the same placement for direct and workflow children, so concurrent launches do not subdivide the parent or
  sibling child TUIs. Operators can switch tabs to inspect each child's native activity and conversation/tool output,
  whether or not approval is pending, and interact with native approval interfaces.
- Update existing adapter/lifecycle regression tests and startup documentation. Verify the reported UI failure with one
  bounded, operator-assisted parallel-launch smoke.

See [design non-goals](design.md#goals--non-goals) for implementation boundaries and the
[delegation delta](specs/delegation/spec.md#scenario-tab-creation-fails) for launch-failure behavior.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `delegation`: Require a separate native tab per interactive child, unchanged focus on launch, inspectable native
  activity, and usable approval interfaces during concurrent direct and workflow execution.

## Impact

- `src/herdr.ts`: Replace pane splitting with native tab creation and claim the returned root pane before agent startup.
- `test/integration.test.ts` and `test/contracts.test.ts`: Update native-command fixtures/assertions and cover
  independent child placement without weakening ownership, cancellation, or failure checks.
- `README.md`: Describe per-child tabs and switching to native interfaces for activity inspection and approvals.
- No new dependencies, public tool inputs, task-detail fields, workflow contracts, permission service, or runtime
  resource owner. Existing children and recorded pane/session references remain usable; no layout migration is proposed.
