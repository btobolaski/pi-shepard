# Tasks

Implementation progress is tracked below. Checked tasks and verifier reports are history, not whole-change release
acceptance or archive authorization.

## 1. Package, configuration, and verification foundations

- [x] 1.1 Create the TypeScript Pi package, declared runtime/peer dependencies, lockfile, and package entry; verify
      clean dependency installation, type checking, and Pi's documented package loading path.
- [x] 1.2 Replace `.config/tools.toml` no-op checks with real test/type-check/format-check commands and include source
      files in existing formatting; verify a deliberate test/type/format failure produces a nonzero result before
      removing it.
- [x] 1.3 Implement catalog/settings loading at the spec-defined paths; verify valid JSON definitions, missing fields,
      incorrect types, invalid names/settings, unavailable models, and workflow metadata/schema errors with automated
      tests.
- [x] 1.4 Document the installation paths, fields, defaults, and trusted-code boundary; verify example definitions load,
      unrelated installation data is ignored, and existing operator files are not overwritten.

## 2. Native-configured interactive children

- [x] 2.1 Implement the bounded local IPC bridge and launch-identity binding; verify separate parents with their own
      children, endpoint/identity binding, malformed or oversized frames, disconnects, and resource cleanup
      automatically.
- [x] 2.2 Implement owned Herdr pane creation and interactive Pi startup without an initial assignment prompt; verify
      environment/cwd propagation, preserved focus, and returned pane/session identifiers with controlled adapter tests.
- [x] 2.3 Apply agent tool configuration using Pi's native selection/exclusion facilities and include child protocol
      tools; verify explicit lists, native `-tool` removal, and the empty application-tool list against native selection
      behavior. Do not add a Shepard tool-call guard or custom nested/unknown-tool behavior.
- [x] 2.4 Consume pi-permission-system's documented interactive-child integration and reported readiness/activity;
      verify successful, delayed, and failed initialization, reload, and shutdown through the consumer boundary without
      duplicating the package's service discovery or permission lifecycle.
- [x] 2.5 Sequence assignment dispatch after successful session, native configuration, bridge, and permission
      initialization; verify automatically that failed or cancelled initialization never submits the prompt and returns
      known diagnostics without an alternate execution-mode fallback.
- [x] 2.6 Document the integration boundary and startup diagnostics; verify examples and automated error assertions
      match the dependency's documented consumer API and Shepard's initialization behavior.

## 3. Explicit tools, task lifecycle, and native history

- [x] 3.1 Implement the eleven separate parent tools and three child tools with the spec-defined inputs and outputs;
      verify tool registration, native argument schemas, errors, catalog/list/inspect results, execution identity
      fields, and complete-output history references through automated contract tests.
- [x] 3.2 Implement guidance, blocking questions, exact replies, and parent wait/notification handling; verify distinct
      parent sessions route only their own children's messages, stale replies fail, endpoint loss releases waits,
      workflow child questions wake parent waits, and idle/busy parent notifications use native queuing.
- [x] 3.3 Implement explicit completion and task/session separation; verify idle, settlement, text, exit, and pane
      closure never imply success, completion disconnects before/after outcome recording fail the call without losing
      recorded results, first terminal outcomes survive late submissions, and mixed tool batches cannot replace results.
- [x] 3.4 Implement interrupt, stop, and owned-pane close using the specified statuses and causes; verify confirmed and
      unconfirmed controls, queued cancellation, question-wait release, workflow descendant cancellation, pane
      ownership, and preserved native history with automated tests.
- [x] 3.5 Implement the shared per-parent admission queue and separate task/activity/connection fields; verify direct
      and workflow children share the configured cap, blocked/idle assignments retain slots, completed/closed
      assignments release them, and cancelled queue entries never launch.
- [x] 3.6 Persist and reconstruct the active-branch task index using native custom entries; verify compaction discovery,
      outcome retrieval, recording failures, disconnected child recovery, and lost workflow coordinators without replay.
- [x] 3.7 Document the tool contracts and recovery limits; verify examples and automated post-task tests cover retained
      sessions, further progress/questions, and immutable original outcomes without reopening workflows.

## 4. Trusted installed workflows

- [x] 4.1 Load the spec-defined installed workflow modules and validate their exports and schemas; verify named lookup,
      local Draft-07 schema support, invalid input before handler invocation, and rejection of unsupported remote
      references or asynchronous schemas. Use ordinary Node loading, not a sandbox or restricted module loader.
- [x] 4.2 Implement the specified `ctx.run` and cancellation signal on the shared child runtime; verify single-agent,
      sequential, and parallel workflows, unique step keys, the parent admission limit, and identical native
      configuration for direct and workflow child launches.
- [x] 4.3 Implement enforced output validation and invocation lifecycle tracking; verify non-JSON/invalid output,
      handler errors, early returns with outstanding children, handled child failures without retries, and workflow
      stop/failure cancellation without closing completed panes.
- [x] 4.4 Document module/context/outcome contracts and cooperative cancellation with small single-agent and parallel
      examples; verify examples through automated runtime/schema tests without porting existing review workflows.

## 5. Final verification

- [x] 5.1 Run automated tests, type checking, formatting checks, and package loading from a clean install; record
      results and verify configured project tools execute real checks rather than no-op commands.
- [x] 5.2 Perform the single operator-assisted smoke pass after implementation: launch one configured interactive child,
      handle one human permission request through pi-permission-system, exchange a message/question and reply, and
      explicitly complete while retaining the child's TUI. Record the observed result once. This is not a recurring
      checklist; do not repeat it automatically after code changes or review feedback, and do not add grouping, load, or
      version-certification exercises. Subsequent verification uses automated tests. Observed: smoke pass completed with
      operator confirmation; the child's TUI was retained.
- [x] 5.3 Reconcile operator documentation with the implemented spec contracts and automated results; verify native tool
      semantics, permission ownership, recovery limitations, and the one-time manual-test boundary are described
      accurately.

## 6. Native submission and wait-limit clarifications

- [x] 6.1 Reconcile existing assignment, guidance, control paths, and operator documentation with native API handoff and
      preflight observability limits; extend existing automated checks to verify that initialization precedes handoff,
      submission does not claim acceptance/execution, and unobserved cancellation retains `pendingControl` and unknown
      activity. Do not add Shepard acknowledgement, fencing, or recovery machinery.
- [x] 6.2 Reconcile `shepard_wait` timeout validation and documentation with the inclusive integer range 1–2,147,483,647
      milliseconds; verify 1 is accepted and the maximum arms a real wait for an unfinished task instead of returning an
      immediate timeout. Verify maximum+1 and larger values fail explicitly before timer creation, without clamping.
      Preserve outcome/question/timeout and parent-turn cancellation behavior.

## 7. Existing-contract corrections

- [x] 7.1 Preserve a small notification routing envelope and inspection reference outside native truncation; apply the
      same rule to compaction reminders and test oversized single-line payloads.
- [x] 7.2 Close workflow step admission coherently before final result capture/validation; test getter-triggered late
      steps, settlement of admitted children, accepted-snapshot validation and immutable child outcomes.
- [x] 7.3 Release endpoints/temp directories after pre-pane startup failure, handle server-lifetime errors, and
      coordinate overlapping parent initialization/replacement/shutdown. Preserve retained child sessions and history;
      do not add automatic pane closure or persistent recovery/generation machinery.
- [x] 7.4 Load only the validated selected agent/workflow for named invocation, sharing parsing and validation with
      catalog enumeration; test that unrelated modules are not initialized. Preserve native Node module loading/caching
      for workflows and uncached per-call agent reads.
- [x] 7.5 Enforce paired paneId/paneOpen presence internally with the approved flat interface and narrow the actual
      model where consumed; verify these invariants with focused checks in the existing automated suites.

## 8. Native selection and permission ownership correction

- [x] 8.1 Remove the loadout snapshot and readiness-driven `setActiveTools` mutations from `src/child.ts`, leaving
      native selection and normal reload to Pi. Verify no Shepard clearing/restoring remains; do not replace it with
      saved loadouts, tool-policy flags, persistence, or another policy mechanism. Reconcile the affected README
      ownership/startup wording with this removal.
- [x] 8.2 Update affected existing checks, replacing readiness-driven empty-list/restore assertions with unchanged
      native selection during initialization and Pi-owned reload behavior. Verify dispatch waits for successful
      initialization and the required delegation acknowledgement, preserving exact-session binding, fresh binding after
      reload, and startup failure diagnostics. Do not duplicate the provider's permission machinery.

## 9. Combined corrective pass

Completed IPC/live-owner corrective pass. These checked tasks record work performed, not a requirement to retain the
machinery or tests replaced below. The current design/specifications and group 10 supersede contradictory historical
implementation prescriptions; completed work remains checked.

- [x] 9.1 Mechanically split `test/runtime.test.ts`: retain runtime coordination/recovery there, move child-adapter
      cases to new `test/child-adapter.test.ts` and workflow cases to new `test/workflow.test.ts`, and extract shared
      fixtures/support to non-test `test/runtime-fixture.ts`. Preserve every existing case, assertion, and teardown;
      verify the move-only suite before behavior changes and keep moves distinguishable from new test logic. No
      test-module imports, fixture redesign, runner/framework changes, file-length cap, or extra cases merely for the
      split.
- [x] 9.2 Add approved runtime `birpc@4.2.0`/`split2@4.2.0` and dev `@types/split2@4.2.3`, updating the lockfile.
      Replace bespoke `Peer` framing, correlation, pending requests, dispatch, and ordinary timeout/closure machinery
      with one library RPC binding; keep domain question waits separate from short registration/reply/cancel calls.
      Retain application identity/operation validation and readable JSON diagnostics. Verify duplex glue, closed method
      tables, close/error propagation, bounded unfinished character buffering, and completed-record UTF-8 byte rejection
      before JSON parsing; do not retain the old machinery under a wrapper.
- [x] 9.3 Replace fragmented live-child bookkeeping with one resource owner in new `src/live-child.ts`; remove
      `Endpoint.current` and separate `Runtime.launches`/`endpoints`/`peers` authority. Claim acquired panes before
      persistence and join pending native commands during teardown, keeping task records/outcomes separate. Use native
      command bounds plus a readiness-only wait, not overlapping or whole-launch deadlines. Test late acquisition during
      stop/close/disposal, active-branch transitions without stale writes, cleanup, and unchanged terminal outcomes;
      preserve retained native sessions without automatic pane closure or new recovery/fencing machinery.
- [x] 9.4 Retain the current failed parent initialization's cause in its lifecycle owner and include it in dependent
      tool errors. Verify Pi still receives the original rejection and that a new attempt supersedes the old failure,
      including a second failure and later success. Invalid native history may still fail startup; do not skip/repair
      records or add a diagnostic log, salvage, or replay mechanism.
- [x] 9.5 Repair control handling: explicit close relinquishes a live or recovered pane-less starting task and its slot
      without claiming pane closure/process termination; stop and interrupt cancel parent-owned pending questions
      independently of native abort confirmation. Test close during acquisition, delayed registration/reply/cancel, and
      stale replies across child-adapter/runtime boundaries, preserving exact question outcomes, immutable task
      outcomes, and pending/unknown native cancellation without delivery guarantees.
- [x] 9.6 Reject arrays with extra own properties or symbols that JSON persistence would discard in the existing shared
      JSON validator, without a new serializer. Extend focused catalog/workflow checks; preserve initial-return and
      final captured-result validation, closed final step admission, accounting for children admitted while outstanding
      work settles, and workflow-owned response validation/bounded corrective attempts without engine retries.
- [x] 9.7 Include symlink-installed agent files and workflow directories in catalog enumeration whenever named lookup
      accepts them, using the same validation. Extend `test/catalog.test.ts` for both forms and preserve
      invalid-definition diagnostics, ignored unrelated data, selected-only named loading, and existing loading/caching
      behavior; add no cache or index.
- [x] 9.8 Reconcile affected README ownership, diagnostics, close/question, catalog, JSON, and readiness-limit wording
      with the implemented pass. Run configured full tests, type/format checks, package loading, and strict OpenSpec
      validation. Inspect the complete diff for removed transport/registry responsibilities and preserved native
      selection/reload, permission-before-factories, exact-session/fresh binding,
      initialization-plus-acknowledgement-before-dispatch, native uncertainty, and workflow boundaries. Follow the
      existing task 5.2 boundary; add no verification diary or findings ledger.

## 10. Replace navigation-coupled execution ownership

Completed ownership/control replacement following assessment `e1852da6`. These checks record work performed, not a
requirement to retain its implementation mechanisms. Groups 1–9 remain earlier implementation history; pending
corrections are in group 14.

- [x] 10.1 Separate branch-reference visibility from stable parent execution ownership. Remove navigation-driven
      retirement/reconstruction, cold-loss processing of retained live work and duplicate lifecycle/protocol forwarding.
      Retain the same live outcome/questions/controller/resources/admission through older history and cancelled
      navigation; hidden unfinished work keeps its slot and unreferenced queued/pre-dispatch work cannot dispatch.
      Authorize facts, reminders, notifications and dispatch against the actual current native branch at each append or
      handoff, including asynchronous reply/control/workflow continuations, not cached visibility or post-tree ordering.
      Extend existing contract/runtime/workflow checks using the real in-memory SessionManager: hold another post-tree
      handler after leaf selection and reject absent-task publication; cover retained older references, cancelled
      navigation, hidden admission and deferred continuations. Do not add ancestry guards, rollback/reconnection, branch
      synchronization, backfill or stronger guarantees for operations/messages already handed to Pi. Finish removing the
      Events/Reports forwarding sandwich rather than rename it: remove `src/live-child.ts` and fold resource ownership
      into `src/runtime.ts`. Enforce workflow eligibility at the common assignment boundary so a newly visible ready
      child cannot dispatch after its workflow stops or fails.
- [x] 10.2 Separate actual cold recovery from reference navigation. Validate only Shepard-owned replay records,
      including kinds/statuses and required identity, before use; fail fast with a labeled initialization cause and
      preserve usable current causes in dependent tools. Apply connection uncertainty/question cancellation and
      coordinator_lost only for actual cold recovery, with no relaunch or lost workflow reconstruction. Table-drive
      malformed records and valid unrelated native/extension data in existing recovery/contract tests; never validate
      Pi's storage format, skip, repair, salvage or migrate records. Validate replayed workflow results with the
      existing JSON-value validator and labeled replay cause; accumulate collections privately without copying
      accumulated history or mutating native entries. Reference membership needs fresh native checks, not full
      replay/record validation.
- [x] 10.3 Remove unnecessary resource-lifetime obligations: store private file instruction snapshots in Pi's sessions
      directory (default ~/.pi/agent/sessions/) under parent-session-file-stem directories, using the existing native
      parent session ID when no session file exists. Keep launched snapshots as operator/session-cleaned launch
      artifacts outside IPC cleanup, without inline instructions or post-launch cleanup coordination; allow unused
      pre-launch cleanup. Release consumed prompt/instruction payloads while retaining identity and resource references.
      Close recovered panes through owned/joined actual close operations without manufacturing launch/readiness
      machinery. Reuse held acquisition/close tests to prove resources are claimed before recording and remain owned
      through real shutdown/reload, known references survive unavailable recording, snapshots use the expected directory
      for both file-backed and file-less parents and survive IPC teardown, and disposal joins pending closes. Do not
      auto-close retained sessions or retry failed disposal. A pane-less relinquishment waiting for acquisition must not
      mask a later explicit known-pane close: own/join actual native operations, not synthetic close lifetimes. Surface
      all observed disposal failures and secondary cleanup failures without replacing primary startup causes. Correct
      the endpoint-cleanup test to establish and inspect the real IPC directory from input.binding.endpoint.
- [x] 10.4 Share local question cancellation and best-effort child notification across stop, interrupt, close and
      workflow-descendant paths, including early startup. Release child waits on observed cancellation, retaining exact
      question outcomes, legitimate post-task interaction and unconfirmed native-abort semantics. Extend existing
      child-adapter/runtime/workflow checks for early/delayed ask/reply/cancel and navigation while control settles; add
      no message generations, delivery or ordering guarantees. Owned descendant control must continue despite hidden
      child references or failed workflow recording, without publishing hidden child facts. Explicit stop of a terminal
      workflow still reaches unfinished descendants/current questions while preserving its first outcome; pre-dispatch
      cancellation must not fabricate native abort, and unconfirmed handed-off abort retains pending/unknown state.
- [x] 10.5 Keep one binding/diagnostic authority: refuse bound identity-changing commands using native
      session_before_switch/session_before_fork hooks with an explanation; preserve ordinary interaction and
      same-session reload. Accept a validated same-launch replacement before the old close callback without allowing an
      unidentified candidate to evict the current binding. Surface ongoing post-readiness initialization failures
      through the task/diagnostic owner while preserving terminal outcomes and current causes. Extend existing binding
      and child-adapter checks for replacement ordering, invalid candidates, identity refusal/reload and later
      initialization failure; add no reconnect loop or close-acknowledgement protocol. Classify shutdown for the
      admitted same-session-file resume consistently with reload, not exit/failure, preserving genuine cancellation
      observations.
- [x] 10.6 Complete bounded maintenance within the replacement: Catalog owns the default 8; listing definitions does not
      read/validate concurrency settings while launches still refresh and validate them. Detach settled workflow
      contexts, avoid unchanged-question comparison work and use raw internal accessors where snapshots are unnecessary,
      preserving cloning at external boundaries. Remove only the unused HerdrCommand export and retain useful production
      test seams; mark the protocolTools/nativeTools exports with concise intentional-test-seam comments. Operator
      decisions: production use does not invalidate these deliberate exports; reject unsupported format constraints at
      workflow definition loading without format dependencies/implementations; restore TypeScript formatting to 120
      columns with treefmt as the sole authority. Preserve the local-reference/Draft-07 policy walk. Project
      notification fields before boundary cloning, use an operation-local question lookup instead of repeated array
      comparisons, finish neutral no-usable-connection wording and keep the default 8 solely in Catalog. Remove
      duplicate runtime wait-bound validation already owned by the native tool schema. Verify these changes,
      invalid-settings catalog independence, launch refresh, settled-context failure and external snapshot isolation in
      existing suites; add no maintained caches/indexes, result comparison/freezing, dependencies or CI wiring.
- [x] 10.7 Run normal configured implementation verification: full tests, type/format checks, package loading and strict
      OpenSpec validation. Inspect the complete diff for removed navigation/cleanup/forwarding/payload obligations and
      preserved native/permission/workflow boundaries, and reconcile affected operator documentation. Remove disposable
      temporary review inputs in that later implementation handoff, not as another backlog. Follow task 5.2; add no
      recurring smoke pass, evidence campaign, verification diary or findings ledger. Checked tasks and verification
      reports do not authorize release acceptance or archive.

## 11. Remove remaining close-ordering and event-inference responsibilities

Completed close-ordering/event-inference pass against assessed baseline `cc0f3241`. These checked tasks record work
performed, not recurring pending work or a requirement to retain their implementation mechanisms.

- [x] 11.1 Remove startup completion as a prerequisite for closing an already-known pane and remove close/IPC ordering
      intended to make cancellation delivery win over endpoint loss. Keep local question cancellation, best-effort
      notification, and ownership/joining of actual acquisition, close and disposal operations. Adapt affected existing
      close checks to permit cancellation or endpoint-loss errors while retaining local state, prevented assignment and
      real operation assertions, including later known-pane close after pane-less relinquishment.
- [x] 11.2 Replace snapshot-to-event inference in `save()` and its callers with known operation records through one
      shared publication/error boundary. Remove history slicing, question identity comparisons and generic snapshot
      differences without another store/reducer/reconciliation mechanism. Preserve required recording before creation or
      completion acceptance, owned observations despite unavailable publication, fresh branch authorization, journal
      compatibility, outward snapshot isolation and no cross-branch backfill.
- [x] 11.3 Replace manual readiness timer/race/cleanup bookkeeping with Node timeout/composed abort signals. Preserve
      the 30-second readiness-only deadline after native startup, cancellation and actionable timeout diagnostics; adapt
      the existing runtime test to verify outcomes rather than global `setTimeout` implementation details.
- [x] 11.4 Inspect the complete bounded diff and affected paths; run configured full tests, type/format checks, existing
      package-loading checks and strict `initial-version` validation. Record readiness before the installed OpenSpec
      reviewer workflow over `cc0f3241..@`, with pass-numbered todos and permission before a third batch. Add no new
      test files/infrastructure, dependencies, formatting sweep, repeated smoke or verification diary.

## 12. Approved boundary corrections

This group records boundary-correction work against assessed baseline `1e10f9ad` (Simplification pass 2), using reviewed
planning revision `54a65eb2`. Groups 1–11 remain completed history. Checked tasks record work performed, not recurring
pending work or release/archive authorization. Current specifications/design govern implementation, not contradictory
historical implementation prescriptions. Code placement and helper layouts remain implementation choices; moving
structures is not itself simplification. Each correction includes its focused existing-suite checks and any affected
existing operator wording; the final task covers integration verification only.

- [x] 12.1 Honor existing cancellation between native startup commands. After parent retirement, claim a returned pane
      and preserve its known reference/diagnostic without allowing the acquisition callback's normal return to authorize
      another startup command. Retain joining of already-started native operations under their existing bounds. Extend
      existing Herdr/runtime checks by holding acquisition across retirement: assert no subsequent agent-start command
      is handed off, separately from no assigned prompt, while ownership, diagnostics and joining remain intact. Add no
      promise of handed-off command cancellation, process termination, automatic pane closure or new launch deadline.
- [x] 12.2 Enforce the existing workflow schema policy at actual schema locations and all permitted local-reference
      targets, regardless of container. Keep Draft-07/local-reference/non-async restrictions and unsupported-format
      rejection at definition loading for both input and output schemas. Extend existing catalog checks for direct,
      referenced `$defs` and equivalent other reference-target bypasses, and literal `const`/`enum`/default data and
      property names that resemble keywords. Do not fix only one container, add format implementations/dependencies or
      dialect support, build a general-purpose resolver or impose a blanket stricter keyword policy.
- [x] 12.3 Preserve Pi's native tool-selection interpretation while appending protocol tools. Extend existing native
      selection checks for native-valid whitespace, comma-separated and empty tokens alongside explicit/modifier
      selections; compare application selection and diagnostics with Pi's own parsing rather than a new Shepard grammar.
      Do not reject otherwise valid operator input to fit the append helper or introduce another selection validator.
- [x] 12.4 Apply the approved read-time branch visibility outcome to public workflow `children` arrays consistently in
      inspect and wait. Use existing branch/runtime checks to hide child references while retaining the workflow, and
      verify both outward arrays, unchanged all-owned admission/coordination/cancellation and unchanged wait wakeup
      rules. Direct inspection/control of absent children remains unauthorized, and returned references gain no promise
      of usability after later navigation; do not filter internal descendants to implement the public projection.
- [x] 12.5 Enforce current-validated-binding authorization automatically at a common invocation boundary for every
      non-handshake `ParentMethods` call, including new methods, without per-handler `bound()` obligations. Inspect the
      complete method surface for automatic coverage and extend existing bridge/runtime checks for current, superseded
      and unidentified channels, candidate replacement and legitimate initialization/post-task/hidden-owned traffic.
      Keep candidate/launch-identity validation at handshake and the existing channel-ownership meaning, not readiness,
      terminal-status or branch-visibility gates. Retain runtime identity checks without mandating signatures, module
      splits, phase models or an Events/Reports forwarding interface.
- [x] 12.6 Inspect the complete corrective implementation diff and run configured full tests, type/format checks,
      existing package-loading checks and strict `initial-version` validation. Verify the five outcomes and retained
      native/permission/ownership/workflow boundaries without unrelated cleanup or stronger guarantees. Follow task
      5.2's spent one-time smoke boundary; add no dependency-installation, verification-diary or evidence campaign.

## 13. Readiness, replacement and responsibility follow-up

Completed follow-up against assessed implementation `3fccbd27`; previously reviewed planning revision: `54a65eb2`.
Groups 1–12 remain completed history; the supplied 293-test PASS is advisory, not acceptance or archive authorization.
This group tracks only X1, X2, C4 and C6 plus normal integration verification; implementation design remains with the
implementation agent. Remaining corrections are in group 14.

- [x] 13.1 X1: Reconcile initialization with current valid readiness after an early ready connection disconnects or is
      superseded by an unready validated binding during native startup. Extend existing held-startup/binding checks for
      both cases: obsolete acknowledgement cannot complete initialization, current valid readiness succeeds or
      initialization fails within existing bounds rather than remaining starting, and no assignment reaches an unready
      binding. Preserve native command bounds and the readiness-only deadline after startup; add no whole-launch
      deadline, reconnect mechanism, polling or termination promise. Common RPC authorization remains binding identity,
      not a readiness gate for every method.
- [x] 13.2 X2: Cancel a retired connection's pending parent questions locally when a validated replacement takes over,
      without depending on the old socket's close callback or advertising those questions as answerable through the
      replacement. Extend existing question/replacement checks for preserved history and stale-reply rejection, late
      old-channel callbacks not cancelling legitimate replacement questions, invalid/unidentified candidates leaving
      current questions intact, and legitimate post-task interaction. Preserve best-effort notification; require no new
      question generations, acknowledgements or delivery ordering.
- [x] 13.3 C4: Reassess responsibility for the local-target lookup that duplicates Ajv's JSON Pointer, base-ID and scope
      rules. The implementation agent owns the smallest complete resolution within the unchanged approved schema policy;
      moving the algorithm into an adapter or adding speculative guards does not resolve the responsibility concern. No
      present schema-policy bypass was demonstrated; do not claim native alternatives have been exhausted. Keep this
      item pending until addressed or the owner explicitly accepts the remaining trade-off. Do not weaken the workflow
      contract, mandate a replacement architecture or amend the design merely to bless the current implementation.
      Preserve relevant existing schema-policy checks for any implementation change. Owner decision: retain the existing
      raw-target resolver unchanged and accept its Ajv-specific alias, JSON Pointer and base-ID/scope coupling,
      including upgrade-drift risk; the responsibility has not been removed.
- [x] 13.4 C6: Apply the owner's decision: one definition of the protocol record-size bound, with no copied numeric
      constant in tests. Remove assertions on the diagnostic's size value or wording. Preserve behavioral checks for
      byte-bound rejection, completed UTF-8 records rejected before parsing, socket closure without handler dispatch,
      and outbound rejection before socket handoff with subsequent valid traffic still usable. This is
      implementation/test-quality work, not a new runtime requirement or fixed numeric public guarantee; do not
      prescribe an export or helper layout.
- [x] 13.5 Inspect the complete follow-up implementation diff and run configured full tests, type/format checks,
      existing package-loading checks and strict `initial-version` validation. Verify X1, X2 and C6 with their retained
      boundary behavior, and either completion of C4 or the owner's explicit acceptance of its remaining trade-off.
      Reconcile affected existing operator wording and preserve native/permission/ownership/workflow boundaries. Follow
      task 5.2's spent one-time smoke boundary; add no dependency reinstall, recurring smoke pass, unrelated review
      recommendations, replacement reports, findings ledger or verification diary.

## 14. Approved execution and validation corrections

Follow-up against assessed implementation `ebedb4dd`; prior planning revision: `0119ecdf`. Groups 1–13 and their
verification results remain implementation history, not release acceptance or archive authorization. Items group
responsibilities; checkboxes do not prescribe patch boundaries. Use existing test infrastructure and behavioral
assertions. Mechanisms, wire methods, signatures and internal layout remain implementation-owned; missing child
session-file handling stays conditional/deferred.

- [x] 14.1 Reconcile initialization/dispatch with provider-reported readiness loss on the same validated open
      connection. Reuse held-startup/provider seams for early ready followed by initializing/unavailable: await current
      readiness, actual initialization failure or existing expiry, not premature assignment using obsolete readiness.
      Preserve native command bounds, the post-startup readiness-only deadline and identity-only binding authorization,
      without polling, reconnect, whole-launch deadline, tool-selection gating, atomic readiness or failed-handoff
      retries. Also reuse close/disposal checks to prove returned and re-read connection state reflects binding
      retirement, rather than remaining connected, independently of outcome, activity and pane/process lifetime.
- [x] 14.2 Keep unexpected late failures of owned native startup observable with known references after
      completed/stopped outcomes, without replacing the first outcome. Reuse held-operation/terminal-before-startup
      checks; distinguish actual preterminal failure from expected cancellation under existing control rules. Trace
      diagnostic conversion on workflow-failure, startup and disposal paths: inject values whose text conversion throws
      and prove required descendant cancellation and owned cleanup still occur, including hidden owned work. Preserve
      publication and resource ownership; add no diagnostic policy/persistence machinery, retries, automatic pane
      closure or termination claims.
- [x] 14.3 Resolve workflow launch-error handling and draining: failure before child creation rejects `ctx.run`, but
      catching or ignoring that promise does not independently fail an otherwise successful invocation. Uncaught
      execution-function rejection still fails it. Reuse workflow/launch seams for caught, ignored and uncaught
      rejection, outstanding admission and children admitted during draining. Success must account for every actual
      child and its terminal outcome; failures involving owned work must not be discarded as no-child attempts. Preserve
      initial/final validation and workflow-owned handling of non-successful child outcomes; add no
      rejection-consumption tracking, fabricated outcomes, retries or new diagnostic policy.
- [x] 14.4 Validate workflow input and output data using JSON's own members: inherited properties must neither satisfy
      required fields nor spuriously violate optional-field constraints. Exercise both contracts through existing
      catalog/workflow seams, asserting validation and execution behavior rather than diagnostic wording. Preserve
      schema policy and the owner's accepted, retained C4 raw-target resolver coupling; do not reopen that decision or
      add a resolver, cache, dependency or new requirement family.
- [x] 14.5 Inspect the complete implementation diff and run configured full tests, type/format checks, existing
      package-loading checks and strict `initial-version` validation. Verify all six outcomes and reconcile affected
      existing operator wording. Preserve native/permission/publication/ownership/workflow boundaries, accepted C4
      coupling, deferred child session-file handling and instruction-snapshot operator/session-artifact cleanup. Follow
      task 5.2's spent smoke boundary; add no installation, repeated smoke, test infrastructure, unrelated cleanup,
      reports or ledgers.

## 15. Retention cleanup

Follow-up against assessed implementation `58817153`. Groups 1–14 remain completed implementation history, not release
acceptance or archive authorization. This group adds no specification behavior or stronger lifecycle guarantees.

- [x] 15.1 Release the engine's local workflow execution wait on stop or Runtime retirement using the existing wait
      helper. Preserve synchronous returns/throws, asynchronous results, actual-child draining and native abort
      uncertainty. In the existing workflow suite, keep a module-rooted execution promise unresolved, prove local
      finalization after stop/disposal, and check late resolution/rejection cannot replace outcomes or go unhandled.
- [x] 15.2 Remove successfully disposed child owners only after startup joining and IPC release succeed. Preserve
      rejected disposal ownership and memoized failure, history, known panes, late acquisition and independently owned
      pane-close operations. Extend existing runtime checks; add no tombstones, replacement index, retries or automatic
      pane closure.
- [x] 15.3 Inspect the complete scoped diff and affected paths; run configured full tests, type/format checks, existing
      package-loading checks and strict `initial-version` validation. Preserve unrelated work and exclusions; add no
      dependencies, test files/framework, inspection API, installation, repeated smoke, replacement reports or
      release/archive claim.

## 16. Retired child initialization reporting

Follow-up against assessed implementation `ddb9e0bb`. Groups 1–15 remain completed implementation history, not
acceptance or archive authorization. Retention cleanup and the adjudicated exclusions remain closed; no new
specification behavior or planning round is added.

- [x] 16.1 Guard the shared child initialization-failure boundary with its existing lifetime authority. Trace bootstrap
      and initializing/ready RPC rejections; retired cancellation must not report a new failure or access retired native
      context, while genuine live failures remain observable. Preserve permission-provider lifecycle and normal reload,
      readiness and binding replacement; add no cached UI/context, per-caller catches, retries or lifecycle machinery.
- [x] 16.2 Extend the existing child-adapter suite with held hello/initializing/ready RPCs and cancellation through
      `session_shutdown` with reason `reload`, allowing detached rejection after native-context invalidation. Prove no
      retired-context access, new failure report or unhandled rejection from retired initialization; retain live-failure
      checks. Test lifetime behavior, not diagnostic wording or a claimed native process crash; add no test file, larger
      fake Pi or production inspection API.
- [x] 16.3 Inspect the complete scoped diff and affected paths; run configured full tests, type/format checks, existing
      package-loading checks and strict `initial-version` validation. Preserve unrelated work and exclusions; add no
      installation, repeated human/model smoke, replacement reports or release/archive claim.
