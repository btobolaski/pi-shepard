# Design

## Context

See [proposal.md](proposal.md#why) for the acceptance blocker and [the delegation delta](specs/delegation/spec.md) for
the changed behavior. A design is included because replacing the native acquisition command changes an external response
contract at an ownership/cancellation boundary.

`src/herdr.ts:51–106` currently creates a downward split of `HERDR_PANE_ID`, claims `result.pane.pane_id`, then starts
Pi in that pane. `Runtime.openNative()` (`src/runtime.ts:610–664`) is the sole production caller of the adapter's
`open`: its ownership callback records the pane before checking cancellation. Direct starts and workflow `ctx.run` share
this path. Resource records and explicit close need only a pane ID, not a tab ID.

Local read-only CLI inspection found Herdr 0.9.5 supports:

- `herdr tab create --cwd <path> --env <KEY=VALUE> --no-focus` (repeatable `--env`).
- Bundled API schema protocol 22: `tab_created` returns `result.tab` and `result.root_pane`; the latter contains a
  string `pane_id`.
- `herdr agent start <name> --kind pi --pane <id> -- <Pi arguments>` starts an agent in an existing shell pane.
- `herdr pane close <pane_id>` remains the existing close operation.

These are command/schema observations, not a live launch or permission-UI verification.

## Goals / Non-Goals

**Goals:**

- Replace the acquisition operation at the existing shared adapter seam, keeping the two-command create/start sequence.
- Preserve exact launch identity, environment, cwd, configuration, early ownership, cancellation checks, command bounds,
  diagnostics, and explicit pane-close semantics.

**Non-Goals:**

- No shared child-tab registry, custom layout manager, minimum-row calculator, topology setting, workspace selector, or
  public API changes.
- No permission-service changes, automatic approval/focus routing, automatic tab/pane cleanup, tab IDs in task records,
  or stronger process-termination guarantees.
- No migration or rearrangement of already-open children or unrelated panes.

## Decisions

### 1. Create one native tab for each admitted child

The operator selected one new tab per child. In `Herdr.open`, replace `pane split --pane <parent> --direction down` with
`tab create`. Keep `--cwd`, `--no-focus`, `SHEPARD_BINDING`, and `PI_PERMISSION_DELEGATION_REQUIRED=1`. Let Herdr select
its native default workspace; Shepard does not introduce workspace grouping policy. Keep the existing managed-parent
precondition (`HERDR_ENV=1` and a parent pane ID).

A shared child tab would still subdivide native activity and approval interfaces and need coordination. Per-child
workspaces add coarser grouping without improving the required isolation over native tabs. See the delegation delta's
[tab-creation failure scenario](specs/delegation/spec.md#scenario-tab-creation-fails) for required failure behavior.

The delegation delta narrows the existing exclusion of workspace/sidebar organization only enough to require per-child
tab placement. Broader grouping remains Herdr's responsibility.

### 2. Claim the root pane and reuse the existing runtime owner

Read the string ID from `result.root_pane.pane_id`; reject a missing or non-string value with an error identifying that
field before claiming ownership or starting an agent. Call `owned(paneId)` immediately after validation and before
`agent start`, exactly as today. Use only that returned ID for startup and explicit close; never the parent's ID.

Keep `PaneAdapter` and task records unchanged. An exception from the ownership callback must prevent the subsequent
startup command, preserving late-acquisition shutdown behavior. A failure after acquisition retains the known root pane
and session references under existing diagnostics rather than retrying or closing automatically. No new timeout is
introduced; each native command retains its 35-second bound.

Explicit close remains `pane close` for the owned root pane, not `tab close`. Herdr owns the native consequence of
closing a tab's last pane; Shepard neither promises empty-tab removal nor closes other panes an operator may have added.
Native Pi history remains separate from the lifetime of the tab.

### 3. Use existing tests for command contracts and a bounded UI regression check

In `test/integration.test.ts`, update the fake creation response and assert the tab command, absence of split targeting,
focus/cwd/environment arguments, root-pane ownership before agent start, and exact owned-pane close. Exercise repeated
opens returning distinct root pane IDs so shared adapter use cannot reuse or subdivide an earlier child's pane. Retain
negative coverage for invalid creation responses and unmanaged parents; cover creation rejection and failure after
ownership without fallback or automatic close.

In `test/contracts.test.ts`, update the real-parent reload/quit late-acquisition fixture to `root_pane` and expect only
`tab create` after retirement, with no `agent start`, automatic close, or new branch facts. Keep existing
direct/workflow runtime coverage unchanged unless a concrete failing assertion requires a topology fixture update.

Command mocks cannot prove terminal layout, activity inspectability, or approval interaction. After implementation, run
one operator-assisted regression at a normal terminal size: launch a direct child and a parallel workflow fanout
comparable to the reported review smoke, confirm distinct unsplit tabs and preserved focus/layout, and switch among
children to inspect their ongoing activity and native conversation/tool output without resizing or cancelling siblings.
Include inspection while no permission approval is pending, independently of the approval check. Then switch to the
native permission interface and exercise approval and denial. Check a child remains interactive after explicit
completion, and explicitly close only an owned child pane. Record observed results; if live supervision is unavailable,
leave that verification incomplete rather than treating automated tests as UI acceptance. Do not build a recurring
acceptance harness.

## Risks / Trade-offs

- More tabs at high concurrency → retain existing admission limits and native Herdr navigation; do not invent grouping.
- Older Herdr installations may lack the command or response shape → fail explicitly; document the required tab-create
  surface rather than silently restoring splits. No minimum-version claim beyond the observed 0.9.5 interface.
- User resizing/splitting or an intrinsically tiny terminal can still obstruct native UI → guarantee no launch-induced
  subdivision, not universal minimum dimensions or layout enforcement.
- Partial native creation with no usable returned pane ID cannot be safely claimed → report the existing startup error;
  do not guess a target, retry creation, or add speculative recovery machinery.
- Last-pane tab removal, live activity inspectability, and real approval behavior were not exercised during planning →
  leave tab cleanup native and verify inspection and approval usability in the bounded smoke rather than inferring them
  from the schema.

## Migration Plan

Apply the adapter, existing tests, and README changes together; run the configured test, TypeScript and formatting
checks, then the bounded regression. New launches use separate tabs; existing recorded pane IDs still work with the
unchanged close path. No stored-data migration is needed. Reverting the adapter and fixture/documentation changes
restores the old layout but also restores the inspection and approval-accessibility defects; it does not rearrange
existing tabs.
