# Design

## Context

`src/child.ts` receives the assignment through the bridge, submits it to Pi, and uses `agent_before_settle` to capture
final errors and `agent_settled` to report idle or interrupted. The parent records a result only through the
`shepard_complete` RPC. Both Herdr hosts and both launch paths use this adapter.

## Goals / Non-Goals

**Goals:** Continue the same native Pi run with a model-visible reminder, without reporting an interim idle state or
changing the parent task contract.

**Non-Goals:** No new RPC, task state, retry setting, replay, or durability guarantee. Do not resubmit the assignment or
call the completion tool on the child's behalf.

## Decisions

1. **Use Pi's actionable settlement boundary.** On a normally ending run, `agent_before_settle` can append a
   `custom_message` draft alongside existing entries and return `continue: true`. The draft supplies the model input
   that makes continuation valid when the current context ends in assistant text; do not gate the draft on the
   pre-injection `context.canContinue`. Defer when an earlier handler requested continuation or Pi reports any pending
   input. Pi does not distinguish passive notes from turn-triggering custom messages here, so a note can let the child
   settle with budget remaining. `agent_end` can precede Pi's own retries and queued work; `agent_settled` is for
   observation, not for starting our own retry loop.
2. **Keep the budget with the live child assignment.** Arm it only on the assignment handoff, never on guidance or
   `agent_start` (which also fires on continuation). Count one for each reminder requested. Stop on acknowledged
   completion, observed disconnect, shutdown, cancellation, or terminal native/initialization failure. Preserve the
   existing failure and interrupt reporting paths. After three, return no continuation request; normal idle reporting is
   unchanged and manual work does not refill the budget.

## Risks / Trade-offs

- The child may still omit the tool call → cap added work at three reminders. The parent can guide or stop the resulting
  idle task as before.
- Reload replaces the child extension instance → do not reconstruct reminder state from history or replay the
  assignment. A later manual completion can still use the normal protocol.
- Native abort or another extension may prevent a requested continuation → defer to Pi rather than retrying outside its
  boundary or claiming delivery.

## Migration Plan

No migration is required. The change adds no settings or persisted task records.
