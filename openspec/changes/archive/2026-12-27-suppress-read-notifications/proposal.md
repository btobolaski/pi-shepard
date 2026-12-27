# Proposal

## Why

A parent that waited for and reviewed 15 direct child results still received 15 follow-ups after it finished. Shepard
hands each notice to Pi before the parent can read the result, and cannot recall it later.

## What Changes

- **BREAKING**: A direct child that completes, fails or stops no longer always requests another parent turn. During a
  parent run, hold its notice until Pi settles the run. Suppress it if a successful `shepard_wait` or `shepard_inspect`
  returns that child's terminal detail before handoff.
- Request one follow-up per unread, visible outcome at settlement. Outside a parent run, request it immediately.
- Keep blocking questions immediate, progress on the next turn and workflow notifications unchanged. Do not batch unread
  notices or change when child sessions close.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `delegation`: Replace unconditional direct child follow-ups with the same unread-outcome rule used for workflows.

## Impact

The change affects notification routing in `src/runtime.ts` and `src/index.ts`, the parent contract tests and the
notification descriptions in the README and parent skill. Parents can use the returned outcome without waiting for a
second message. No tool, configuration, history format or dependency changes are needed.
