# Proposal

## Why

Herdr tab creation returns before the new shell necessarily becomes available for `agent start`; a supervised trace
confirmed that Nushell's direnv/Nix initialization can make Shepard's immediate start fail with `agent_pane_busy`.
Shepard must handle that rejected pre-launch attempt rather than require Herdr or the operator's shell configuration to
change.

## What Changes

- Retry only Herdr's structured `agent_pane_busy` rejection while the same direct or workflow child is still starting,
  using its already-owned new tab root pane and unchanged launch identity.
- Treat the existing 35-second agent-start command allowance as one budget across attempts and retry delays, rather than
  resetting it per attempt; tab creation retains its separate command bound.
- Make retry delays cancellation-aware and prevent another attempt after cancellation or parent retirement, without
  promising cancellation of an already-handed-off command.
- Fail immediately on other or unclassifiable errors, and preserve known pane/session references and explicit
  pane-scoped cleanup when startup cannot complete.
- Preserve the separate post-start 30-second session/bridge/permission readiness wait and exact-session dispatch gating.
  This does not retry task outcomes, assignments, or ambiguous handoffs.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `configured-execution`: Add bounded, busy-only native agent-start handling shared by direct and workflow launches,
  with cancellation and existing initialization boundaries preserved.

## Impact

- Implementation will affect Shepard's native command/launch adapter in `src/herdr.ts` and cancellation propagation from
  `src/runtime.ts`.
- Extend existing adapter, runtime, and lifecycle contract tests; update `README.md` to distinguish rejected pre-launch
  attempts from non-retried task or message handoffs.
- No new dependencies, public launch parameters, persistent retry state, or changes to Herdr, shell configuration,
  operator configuration, permission ownership, tab placement, or explicit close semantics.
