# Design

## Context

See `proposal.md` for scope. Groups 1–13 and their verification results record implementation history, not release
acceptance or archive authorization. Last assessed implementation: `ebedb4dd`; prior planning revision: `0119ecdf`.
Group 14 tracks the six approved execution/validation corrections. C4's raw-target resolver and Ajv-specific coupling
were retained with owner acceptance, not removed.

Pi is fixed. Its native branch reader, custom entries, interactive sessions, message queues, cancellation and lifecycle
hooks are the integration boundary, not an upstream change request. Herdr hosts native interactive children;
pi-permission-system owns permission readiness and human decisions.

## Goals / Non-Goals

**Goals:**

- One configured-child path and one execution/resource authority for each owned operation.
- Branch-selected references without rewinding retained live facts, workflow controllers or admission.
- Actual-current-branch authorization at publication/dispatch boundaries, independent of post-tree handler order.
- Fewer lifecycle, protocol, cleanup and data-copying obligations; existing types and test seams where sufficient.

**Non-Goals:**

- Pi changes or a Pi-owner handoff; new dependencies, transport frameworks or another task-phase machine.
- A second journal, outbox, recovery service, branch mirroring, history backfill or disk/cache reconciliation.
- Mandatory request-entry ancestry guards: the exploratory check did not establish a supported caller scenario.
- Immutable accepted-result comparison/freezing, automatic retry of failed disposal, or stronger native guarantees.
- New caches/indexes, administration APIs, CI wiring, benchmarking or evidence campaigns; existing proposal exclusions
  and the one-time smoke boundary remain unchanged.
- File-length-driven decomposition, immutable-export assumptions or concurrent catalog loading.
- Shell-readiness retries, prose matchers, polling or broader Herdr investigation; optional
  export/configuration/whitespace cleanup from review inputs.
- Missing child session-file handling remains conditional/deferred, outside this corrective scope.

## Decisions

### 1. Keep native configuration and existing IPC offloading

Use the existing TypeScript Pi package, role-specific tools and operator-installed definitions. Pi owns tool
selection/exclusion and normal reload. Composing selections with protocol tools must preserve native-valid whitespace,
comma-separated and empty-token handling. Do not reject valid input to fit composition, duplicate Pi's selection
validator, hide/restore tools or add another tool-call policy. pi-permission-system owns pre-readiness blocking,
exact-session delegation readiness and human authorization. Follow configured-execution's initialization-before-dispatch
requirement without duplicating that provider's lifecycle. Preserve unpredictable launch-bound endpoints in owner-only
directories, exact parent/task/session binding, explicit cwd and unfocused Herdr pane creation. Start interactive Pi
without an assignment prompt; permission delegation is required before extension factories run, and assignment handoff
waits for successful initialization and acknowledgement.

Keep the landed `birpc`/`split2` binding and existing dependencies. Generic dispatch, correlation, pending calls and
ordinary timeout/closure handling stay library-owned. Retain only application identity/argument checks, closed method
tables, JSON-safe errors, bounded unfinished character buffering and completed-record UTF-8 byte checks before parsing.
One ordinary RPC binding carries short calls; human question waits remain domain state. Native model abort is not RPC
wait cancellation. Preserve the tool contracts and native notification distinction: questions/outcomes use follow-up
queuing to wake the parent; progress waits for the next turn without forcing one. Keep native command bounds and the
readiness-only deadline after native startup commands, not a new whole-launch deadline. Early readiness cannot establish
successful initialization if its connection disconnects or is superseded by an unready validated binding before those
commands finish. Resolve against current valid readiness or fail within the existing readiness bounds rather than
remaining starting; never dispatch an assignment through an unready connection. Add no reconnect mechanism, polling or
process-termination guarantee. This is assignment sequencing, not a readiness gate for every RPC method.

A provider-reported transition back to initializing/unavailable on the same validated open connection also invalidates
earlier readiness. Initialization must await current valid readiness, actual initialization failure or expiration of the
existing readiness bound, not attempt assignment using an obsolete acknowledgement. Consume the provider's report, not
its lifecycle responsibility. Keep binding authorization independent of readiness; wire methods, signatures and internal
representation remain implementation choices. No atomic-readiness guarantee, tool-selection gate or retry of a failed
assignment handoff is added.

Alternative rejected: replacing the transport again or wrapping the old bookkeeping would add responsibilities rather
than remove them. Keep useful production adapter seams; remove only the unused `HerdrCommand` export, not testability.
Mark retained `protocolTools`/`nativeTools` exports with concise comments explaining their deliberate test-seam
exposure.

### 2. Separate reference visibility from execution lifetime

The parent's execution ownership retains live tasks, first accepted outcomes, current questions, workflow controllers,
resource handles and admission state. The selected native branch determines which task references are visible, not which
real operations still exist. A retained reference resolves to the same live task even through an older snapshot; never
hydrate older fields over it. Historical references without live execution do not manufacture a coordinator, connection
or launch. Reading another branch is not cold recovery.

The operator-approved public workflow `children` projection includes only selected-branch-visible references at read
time, in both inspect and wait. Keep that projection separate from internal all-owned descendants: filtering does not
change ownership, admission, coordination or cancellation. It grants no direct parent-tool access to absent children,
changes no wait wakeup rules and promises no continued reference usability after later navigation.

Use Pi's current `ctx.sessionManager.getBranch()` to derive reference visibility. `session_tree` can refresh the view
and reconsider eligible work, but must not retire/reconstruct the execution owner. Do not dispose in
`session_before_tree`: cancelled navigation leaves existing live state and connections intact without rollback or
reconnection. Only the parent's actual shutdown/reload retires that execution owner and joins its pending native work. A
child's same-session reload replaces its binding within still-live parent ownership.

Admission counts the parent's owned unfinished work, including hidden work holding slots, not the filtered task list.
Unreferenced queued/pre-dispatch work does not dispatch into the selected branch. Already-started native commands stay
owned even if their task becomes invisible; acquire and retain returned resources before trying to record them.

Use types to distinguish reference/history data from owned execution and resource handles. Do not add defensive flags, a
second task-phase machine or parallel lifecycle authorities. Class names, a reducer, keeping `Runtime`, deleting
`save()`, and the record-writing layout are implementation choices, not requirements.

Alternative rejected: navigation-driven retirement plus reconstruction treats still-live work as lost and needs
compensating cleanup/reconnection. Moving that same obligation into another wrapper is not replacement.

### 3. Authorize publication against the actual current branch

Pi moves its leaf before awaiting post-tree handlers. A child RPC or promise continuation can run while an earlier
handler awaits and before Shepard's handler runs. Cached visibility, a still-live owner, or hook ordering cannot
authorize publication in that interval.

At each existing-task append or notification handoff, consult the actual current native branch and its task references;
keep the check adjacent to the native call without an intervening await. Apply the same rule after awaits in
reply/control/workflow paths and when forming reminders or dispatching queued/pre-dispatch work. Initial references for
newly accepted work still use normal admission; this is not a request-entry ancestry protocol. Hidden work must not
append task facts or submit new notifications into the selected branch.

Keep execution/resource ownership independent of publication availability. Unavailable recording does not relinquish a
pane, native operation or admission slot. Preserve known references in diagnostics and retain live facts without an
outbox or later replay queue. Failed required outcome recording is not accepted completion.

`appendEntry()` writes at Pi's current leaf; there is no non-current-branch writer to invoke. Retaining an accepted live
outcome through older history does not copy that outcome into the older branch's native records. Actual cold recovery
can therefore see only records present on its active branch, not every fact retained by a previous live owner. Do not
repair that difference with synchronization, history backfill or another journal.

`pi.sendMessage()` may defer physical delivery after handoff. Check authorization before calling it, but preserve Pi's
native delivery limits: already-submitted messages or operations cannot be recalled or promised branch-pinned delivery.
The required await-gap check concerns new Shepard submissions, not control over Pi's subsequent queue processing.

### 4. Validate actual recovery without applying it to navigation

On actual cold initialization, parse only Shepard-owned custom records from the active branch. Validate the existing
record discriminants, kinds/statuses and required identity fields before using them. Fail fast with a labeled Shepard
initialization cause on malformed records; never skip, repair, salvage or migrate them. Do not validate Pi's storage
format or other extensions' data. Use existing dependencies/types or a small checked parser, not a new validation layer
for the native session system.

Only actual cold recovery applies missing-connection uncertainty, pending-question cancellation and lost workflow
coordinator rules. It never relaunches children or reconstructs lost workflow execution. A view change does not apply
those transitions to retained live work or rewrite historical records merely because they became visible.

Keep the current parent initialization cause available to dependent tools while preserving the original rejection to Pi.
A later attempt supersedes it normally. Child initialization failures after readiness belong to the task/diagnostic
owner; preserve accepted terminal outcomes and usable current failure causes. Use neutral no-usable-connection
diagnostics rather than inventing phases or claiming process exit.

### 5. Own native resources, not unnecessary launch/cleanup machinery

One authority owns each live child's binding, launch/acquisition work and ordinary IPC teardown. Claim a returned pane
before any persistence attempt, including after stop or retirement, preserving known references in diagnostics when
recording is unavailable. Honor existing cancellation before handing off another startup command, including agent start:
after parent retirement, normal return from the acquisition callback does not authorize further startup. Withholding
only the assigned prompt is insufficient. Real disposal joins already-started native operations under their existing
bounds; it promises no cancellation of a handed-off command, unobserved termination, automatic pane closure, new launch
deadline or retry of failed disposal.

Before a terminal outcome, observed startup failure still fails the task under the existing cancellation rules. After an
accepted terminal outcome, an unexpected failure of an already-owned native startup operation remains observable
diagnostically with known references without replacing that outcome. Expected cancellation keeps its existing meaning.
Diagnostic conversion must not prevent required descendant cancellation or owned cleanup. Preserve existing
publication/ownership limits without new diagnostic persistence machinery, retries, automatic pane closure or
termination claims.

Closing a recovered pane owns and joins the actual close operation, without creating a launch-shaped owner, startup
listener, readiness wait or unused prompt/agent payload. Preserve close ownership until the operation settles even if
shutdown begins. A live/recovered pane-less starting task can still be relinquished without claiming pane closure.

Keep private file-based instruction snapshots in Pi's sessions directory (default `~/.pi/agent/sessions/`), within a
directory named after the parent session file without `.jsonl`, as in pi-subagents' per-parent session roots. Derive it
beside the native parent session file; the usual layout is
`~/.pi/agent/sessions/<workspace>/<parent-session-file-stem>/`. If no native parent session file exists, use its
existing native session ID as the directory name under Pi's sessions directory, not a launch refusal, invented session
file or IPC-temporary fallback. Keep each child's snapshot distinct and outside IPC-only cleanup. Once a child needs its
snapshot, it is an ordinary launch/session artifact removed only by operator/session-artifact cleanup. Pre-launch
cleanup is allowed when no child needs the file. Do not replace snapshots with inline instructions or add post-launch
cleanup coordination. Release consumed prompt/instruction payloads after handoff; keep necessary identity, artifact
references and resources, not full consumed launch inputs.

Use native `session_before_switch` and `session_before_fork` cancellation hooks to refuse bound identity-changing
commands with an explanation. Preserve ordinary interaction and same-session reload. Validate a same-launch replacement
candidate before installing it; an unidentified candidate cannot evict the current binding. Replacement must not depend
on the old socket's close-callback order, a reconnect loop or a close-acknowledgement protocol.

Every non-handshake call into `ParentMethods` must automatically receive current-validated-binding authorization at a
common invocation boundary, including newly added methods. Individual handlers must not remember `bound()`: additions
can omit per-handler checks. Preserve the existing runtime channel-ownership meaning at invocation time, independent of
readiness, terminal task status or branch visibility; legitimate initialization, post-task and hidden-owned traffic
retain their semantics. The handshake keeps candidate/launch-identity validation. A discriminated union does not remove
runtime identity checks. Function signatures, code placement, module splits and helper layouts remain implementation
choices, not requirements; do not recreate an Events/Reports forwarding interface.

Share local question cancellation and best-effort child notification across stop, interrupt, close and workflow
descendant paths, including early startup. Validated replacement locally cancels the retired connection's pending parent
questions without depending on its socket's close callback; preserve their history but do not advertise them as
answerable through the replacement. Late old-channel callbacks must not cancel legitimate replacement questions, and
unidentified or invalid candidates must not disturb the validated binding's questions. Release child waits when
cancellation is observed; delayed traffic cannot reopen a recorded question outcome. Keep exact question IDs, native
abort uncertainty and legitimate post-task interaction, without message generations or ordering/delivery guarantees.
Remove duplicate lifecycle/protocol forwarding rather than preserve parallel authorities behind wrappers.

### 6. Retain workflow and data-contract boundaries with less retained state

Keep trusted installed Node modules, the existing JSON/schema/dialect validation, initial-return validation, final
captured-result validation after draining, closed final-step admission and accounting for children admitted while work
settles. An initially invalid return cannot be rescued later. Workflow code owns child-response validation and bounded
corrective attempts; add no engine retries, model substitution or comparison/freezing of accepted results.

A launch failure before child task creation rejects its `ctx.run` promise, not a fabricated child outcome. Workflow code
may catch it and succeed; ignoring that promise also does not independently fail an otherwise successful invocation.
Uncaught rejection of the execution function still fails the invocation. Success must settle outstanding admission work
and require terminal outcomes for all actual children, including children admitted while outstanding work settles.
Failures involving owned work cannot be silently treated as no-child attempts. Handling admitted non-successful child
outcomes remains workflow-owned. Require no rejection-consumption tracking, retries or new diagnostic policy.

Apply the existing Draft-07/local-reference/non-async policy and unsupported-format rejection during workflow definition
loading to actual schema locations and every permitted local-reference target, regardless of container. `$defs` is a
counterexample, not a one-container fix. Literal `const`, `enum` and default data, and property names, are not
constraints merely because their keys resemble schema keywords; a target used as a schema still receives policy checks.
Implementation technique remains open: add no general-purpose resolver, format implementations/dependencies, dialect
expansion or blanket stricter keyword policy. Keep existing schema-compilation/loading behavior, without compilation
caching, immutable-export assumptions or concurrent catalog loading.

Navigation retaining a workflow reference retains its controller and outstanding work. Stop/failure cancels queued
children and requests native abort/question cancellation under delegation's confirmation rules. Native input submission
remains API handoff only; unobserved abort retains pending control and unknown activity. Trusted code cancellation is
cooperative, not preemption.

Detach settled workflow contexts from their execution owner so late module-held callbacks fail safely without retaining
the parent task index. Eliminate demonstrated unchanged-question comparison work and unnecessary internal snapshots; use
raw internal accessors where a boundary copy is not needed, preserving cloning at external interfaces. These are bounded
removals, not a performance campaign or a replacement serializer/cache.

Catalog owns the default concurrency value of 8. Listing definitions does not read/validate concurrency settings;
launch-time validation and refresh remain live, rather than freezing settings in a parent snapshot. Keep current
selected-only definition loading, symlink discovery and normal Node workflow caching.

### 7. Verify outcomes with existing infrastructure

Keep the landed child-adapter/runtime/workflow test split and shared non-test helpers. Replace tests that exist solely
for removed machinery; preserve behavioral coverage, not obsolete lifecycle expectations. Use the existing real
`SessionManager.inMemory` seam in `test/contracts.test.ts`, deferred gates from `test/harness.ts` and configurable
fixtures from `test/runtime-fixture.ts`, not a larger fake Pi or new runner.

The focused existing-suite checks are specified in
[task group 14](tasks.md#14-approved-execution-and-validation-corrections), alongside the work they verify.

Keep full configured implementation tests, type checks, package loading and strict OpenSpec validation. Make treefmt the
formatting authority in existing formatting/check scripts with TypeScript at 120 columns; add no CI or verification
framework. Planning revision verification is only strict OpenSpec validation, scoped formatting/self-review and the
standing reviewer workflow, not another implementation acceptance campaign. Task 5.2's smoke pass is not repeated.

## Risks / Trade-offs

- Native delivery or preflight may outlive visibility → authorize at handoff, retain ownership and report uncertainty;
  do not promise recall, branch-pinned delivery or stronger cancellation.
- Live facts can exceed an older branch's persisted history → keep the same live task while owned, and constrain actual
  cold recovery to validated active-branch records without synchronization or backfill.
- Native commands can settle during shutdown → claim resources before recording and join existing bounded operations,
  without a whole-launch deadline or automatic disposal retry.
- Retained sessions and instruction artifacts consume resources → leave explicit pane close and
  operator/session-artifact cleanup separate from assignment completion and IPC teardown.
- Trusted code retains host authority and can block the event loop → preserve the documented trust/cooperative
  cancellation boundary, not OS isolation or a malicious-code kill switch.

## Migration Plan

Implement only the pending corrections in task group 14 through normal Pi package/reload mechanisms. Preserve completed
history, the native task-record contract and existing ownership/permission/workflow boundaries. Do not change Pi,
install dependencies, migrate/backfill history or silently restart work.

Rollback disables/uninstalls the extension and closes only explicitly selected owned panes. Native history, retained
instruction artifacts and permission-package-owned records keep their existing owner/operator cleanup boundaries.
