# Design

## Context

`src/runtime.ts` knows why it sends a notice. `src/index.ts` knows whether the parent is running and what its tools
return. Today the runtime marks only workflow notices for deferral. Once the extension sends a follow-up to Pi, it is
too late to suppress it. See `proposal.md` for the effect on direct children.

## Goals / Non-Goals

**Goals:** Use one pending notice per task ID and one rule for consuming it. Keep the recorded outcome available to
waiters immediately, independent of notification timing.

**Non-Goals:** No new read receipts, persistent state, Pi queue management or changes to the public notice payload.

## Decisions

- **Identify the event at its source.** Change the private workflow marker to mean an outcome announcement from
  `finish`. Keep the existing guard that excludes workflow steps. Do not infer the event from terminal status, the
  presence of progress or the request for a turn. A finished child can still ask a question, and an outcome notice can
  include earlier progress.
- **Reuse the workflow handoff path.** Defer outcome notices in the existing pending map during the parent run, not just
  while a wait is active. A child can finish before the parent calls wait. Keep immediate handoff outside a run, the
  visibility check at handoff, the `agent_settled` drain and the existing discard on runtime retirement.
- **Use the returned details, not the selected IDs or wait reason.** Remove the workflow-only restriction from the
  successful wait and inspect result path. After cancellation checks and result construction, remove only matching
  terminal IDs from the same runtime's pending map. A wait can return a question alongside finished tasks. A summary,
  control result or failed read does not count.

## Risks / Trade-offs

- A parent may expect a second turn after reading a result → document that the returned detail is sufficient. An unread
  outcome still requests a follow-up, but not at an intermediate `agent_end`.
- A result can be read after Pi already owns the notice → retain the existing best-effort boundary. Do not promise
  recall or replay on restart.
