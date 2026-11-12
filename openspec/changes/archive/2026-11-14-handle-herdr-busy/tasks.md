# Tasks

## 1. Bounded native busy handling

- [x] 1.1 Add busy-only classification around agent start in `src/herdr.ts`; extend `test/integration.test.ts` with a
      labeled, table-driven classifier test using native-shaped errors. Verify that only an ordinary code-1 exit with
      complete JSON `error.code: agent_pane_busy` is retryable, while other codes, malformed/missing JSON, busy text,
      invalid success JSON, transport errors, timeouts, and killed/signalled exits are not; share the test body across
      cases rather than writing near-identical tests.
- [x] 1.2 Implement immediate-first-attempt retries with one monotonic 35-second start budget, 100 ms cancellable
      pacing, and remaining-time command options; verify controlled-time adapter tests cover busy-then-success,
      persistent busy exhaustion with its last cause, declining positive subprocess timeouts, scheduling past the
      deadline, and sub-millisecond remaining time without a zero timeout or an extra handoff.
- [x] 1.3 Preserve one-time tab creation, ownership before startup, and identical pane/session/configuration arguments
      across retries; verify existing adapter tests plus retry cases show one tab and ownership claim, no start after
      success or non-busy failure, no split/replacement/automatic close, and explicit pane-scoped close after failure.
- [x] 1.4 Update `README.md`'s startup section alongside the adapter change; verify it distinguishes rejected pre-launch
      busy attempts from non-retried assignments/message handoffs, documents budget exhaustion with the last busy cause
      and retained pane/session references, and describes separate tab-create, shared agent-start, and post-start
      readiness bounds without claiming a whole-launch timeout.

## 2. Runtime cancellation and lifecycle integration

- [x] 2.1 Pass existing child-initialization and parent-lifetime cancellation from `Runtime.openNative` to the adapter
      without aborting an in-flight subprocess; verify existing late-acquisition tests and adapter/runtime tests
      preserve ownership and prevent a first start after cancellation or retirement.
- [x] 2.2 In the existing integration/runtime/contract tests, use direct signal-level cases for cancellation during a
      pending delay and an outstanding start, plus one representative end-to-end control to verify combined-signal
      wiring. Verify no later attempt, released delays, original cancellation reason, unchanged first terminal outcome,
      and joined handed-off commands; separately verify non-busy failure after cancellation remains diagnostic. Retain
      existing stop/interrupt/close/workflow/reload/quit plumbing coverage rather than duplicating the new retry cases
      for every cancellation source.
- [x] 2.3 Verify direct and workflow children both exercise the shared busy-handling path with independent panes/budgets
      and no extra task/admission records; extend existing runtime/contract tests to prove no early assignment dispatch,
      the separate 30-second wait begins only after native startup succeeds, and current
      exact-session/early-readiness-loss regressions still pass.
- [x] 2.4 Clarify startup cancellation in `README.md`; compare the wording with the new lifecycle tests to verify it
      promises no future retry after cancellation, not cancellation of an already-handed-off command, confirmed Pi
      termination, or automatic pane cleanup.

## 3. Integration verification

- [x] 3.1 Run `pnpm test`, `pnpm run check`, `pnpm run lint`, and `openspec validate handle-herdr-busy --strict`;
      inspect the complete implementation diff and verify changes remain confined to the shared adapter/runtime,
      existing tests, startup documentation, and this change's artifacts, with no Herdr/configuration/dependency
      changes.
