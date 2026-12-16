# Proposal

## Why

A parent can report a complete four-reviewer result and then answer five redundant Pi follow-ups: one per reviewer and
one for the workflow. The four interactive sessions also stay open until someone closes them individually.

## What Changes

- Route workflow child outcomes to the workflow, not to separate parent turns. Keep the outcomes inspectable, preserve
  progress delivery and let blocking questions wake the parent.
- Notify the parent of a terminal workflow unless `shepard_wait` or `shepard_inspect` already returned that outcome
  before handoff to Pi. Do not try to recall messages Pi already owns.
- **BREAKING**: After a workflow records a valid result, request graceful shutdown of its dispatched children by
  default. Close only the owned Herdr resources after shutdown is confirmed. Workflows that need live follow-up can
  export `retainChildren = true`. A valid report with verdict `FAIL` still counts as workflow completion.
- Limit concurrent automatic Herdr cleanup commands across all workflows of the same parent and reduce repeated checks.
  Keep cleanup independent of assignment admission, result availability and explicit operator controls.
- Report uncertainty or failure separately, without forcing shutdown, deleting session history or changing outcomes.
  Leave direct agents and failed or stopped workflow lifetimes alone.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `delegation`: Define which workflow events wake the parent and how graceful shutdown and native closure are verified.
- `workflows`: Replace default retention after successful execution with cleanup and an installed-workflow opt-out.

## Impact

The parent extension and runtime, workflow loader, child bridge, Pi child extension and Herdr adapters are affected,
along with their tests, README and parent/child skill guidance. Existing workflows that need live sessions after success
must opt out before upgrading. No new model-facing tools, launch options, dependencies or history format are needed.
