# Proposal

## Why

Acceptance testing repeatedly found delegated agents that finish a Pi turn without calling `shepard_complete`. The
parent gets no result unless it notices and sends a follow-up.

## What Changes

- Before an unfinished delegated assignment would settle normally, remind the child to call `shepard_complete` and let
  Pi continue. Send at most three reminders per assignment, and stop sooner when the child receives the parent's
  completion acknowledgement. A failed `shepard_complete` call on a live connection does not reset or consume the
  remaining budget. Defer to pending input, including context-only notes that may not start another turn.
- After the third reminder, let Pi go idle without changing the task outcome. An assignment that still has no accepted
  completion stays `running`, retains its slot, and remains available for manual follow-up or control.
- Do not remind on native failure or cancellation, or treat assistant text as a result.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `delegation`: Give unfinished child assignments bounded opportunities to submit explicit completion while preserving
  existing outcome and session lifetime rules.

## Impact

The same child adapter serves direct and workflow launches on both Herdr hosts. The change affects the child adapter,
its existing tests, and the README; it adds no settings, tools, or dependencies and does not change parent or workflow
result contracts.
