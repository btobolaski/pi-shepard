# Proposal

## Why

Task groups 1–13 record the landed implementation and follow-ups. Reconcile the remaining corrections in permission
readiness, connection reporting, late startup failures, workflow launch-error/draining behavior, diagnostic-independent
cancellation/cleanup and own-member input/output validation. Preserve existing ownership, publication and native limits.
The owner accepted retaining the current raw-target resolver and its Ajv-specific coupling; that responsibility was
retained, not removed, and the data-validation correction does not reopen it.

## What Changes

- Launch configured, tool-restricted interactive Pi children in Herdr while the parent continues working. Use each
  child's native Pi TUI for inspection.
- Keep agents prompt-in/response-out. Put parameterized inputs, structured outputs, and caller customization limits in
  operator-installed workflows; support single-agent, parallel, and sequential coordination without imposing a review
  methodology or acceptance policy.
- Execute installed workflows as trusted host JavaScript, without a sandbox. Installing a workflow is an operator trust
  decision; model-facing calls cannot install code.
- Keep bidirectional guidance, progress, questions, explicit completion, and inspect/wait/control tools. Preserve
  Pi-owned tool selection/reload, permission-provider ownership, initialization-before-dispatch, immutable outcomes,
  shared admission, and workflow-owned result validation, draining, and bounded corrective attempts.
- Separate the selected branch's task references from the parent's execution ownership. Retained references expose the
  same live task, outcome, questions, workflow controller, resources, and admission state, even through older history.
  Hiding unfinished work does not free its slot; cancelled navigation does not retire or reconnect it.
- Authorize existing-task facts, notifications, and pre-dispatch work against Pi's actual current branch at the
  boundary, not a cached view or post-tree handler order. Absent tasks do not publish or dispatch there. Already-started
  native operations stay owned; known acquired resources survive unavailable recording in diagnostics.
- Reserve owner retirement/joining for actual shutdown or reload. Cold recovery reads only validated active-branch
  Shepard records, without relaunch or reconstructed workflow execution. Retaining live facts does not copy them into
  other branches; native submissions and queued messages already handed to Pi cannot be recalled.
- Retain launched children's private file-based instruction snapshots as launch/session artifacts, independent of IPC
  cleanup. Use native child identity-change cancellation hooks, validated same-launch replacement bindings, ongoing
  initialization diagnostics, consistent question cancellation, and catalog listing independent of launch settings.
- Remove duplicate lifecycle/protocol authority, launch-shaped machinery for historical pane close, automatic
  post-launch instruction cleanup, consumed payload retention, and redundant internal copying/comparison. Retain useful
  production test seams; align existing formatting/check scripts with treefmt as the sole authority and restore
  TypeScript formatting to 120 columns.
- Use the existing automated infrastructure for the focused boundary checks and normal configured implementation
  verification. [Task 5.2](tasks.md#5-final-verification) remains the one-time smoke-test boundary.

Task groups 1–13 record implementation history, not acceptance or archive authorization. Pending corrections and their
verification are tracked in [task group 14](tasks.md#14-approved-execution-and-validation-corrections).

This change's specifications supersede `delegation-spec.md`.

Out of scope: Pi changes or a Pi-owner handoff; new dependencies, transports, administration APIs, CI wiring, caches,
benchmarks or evidence campaigns; a second journal, outbox, recovery service, branch mirroring/backfill or disk
reconciliation; mandatory request-entry ancestry guards; immutable-result comparison/freezing; automatic retry of failed
disposal. Existing exclusions remain: review-workflow parity, custom monitoring/grouping UI, remote execution, automatic
worktrees/model fallback, crash-proof delivery and OS sandboxing. Trusted workflows retain host authority.

## Capabilities

### New Capabilities

- `configured-execution`: Operator-installed definitions, independent catalog/settings behavior, retained file
  instruction snapshots, execution identity, and native Pi configuration.
- `delegation`: Interactive children, permission routing, communication, immutable outcomes, branch-reference visibility
  separate from execution ownership, and honest native history/recovery.
- `workflows`: Trusted installed workflows with constrained data contracts, shared admission, and retained live
  coordination across navigation.

### Modified Capabilities

None. The project has no existing main specifications.

## Impact

- Remaining implementation stays within existing permission-readiness consumers, connection reporting, native startup
  failure observation, workflow admission/draining, diagnostic conversion and input/output data validation, plus
  affected existing checks and documentation. C4's accepted raw-target resolver coupling remains outside this corrective
  work.
- Pi is fixed. Herdr and pi-permission-system keep their native responsibilities; no external-project work is assigned.
- The landed `birpc@4.2.0`, `split2@4.2.0` and development `@types/split2@4.2.3` remain the approved IPC dependencies.
  This revision adds none.
- No PoC configuration, workflow ABI, tool surface, or stored-state compatibility is promised. First-release contracts
  remain subject to review; checked tasks and verifier reports do not grant release acceptance.
