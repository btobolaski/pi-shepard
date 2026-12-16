# Tasks

Across all groups, reuse the existing test harness and fixtures. Use table-driven cases where only inputs and expected
outcomes differ.

## 1. Route workflow notifications

- [x] 1.1 Update `src/runtime.ts` to omit terminal announcements for workflow children only. In `test/workflow.test.ts`,
      verify completed, failed and stopped steps still resolve, remain inspectable and release admission. Check that
      questions, progress, post-task messages and direct child completions keep their existing routes.
- [x] 1.2 In `src/index.ts`, defer workflow terminal follow-ups during a parent run and remove notices for terminal
      details returned by wait or inspect. In `test/contracts.test.ts`, exercise four workers plus a waiting parent:
      assert the full result, no status messages before or after settlement, and one workflow follow-up without a read.
- [x] 1.3 Extend those contract checks for an idle parent, two workflows with only one inspected, multi-task wait,
      timeout, cancellation, summary-only reads, branch changes and parent replacement. Verify no unrelated notice is
      suppressed, no hidden notice is sent and no pending notice is replayed. Emit `agent_end` without `agent_settled`
      and assert the notice stays pending until settlement. During manual compaction outside a run, assert immediate
      handoff even with `isIdle()` false and no settlement event.
- [x] 1.4 Update `README.md` and `skills/pi-shepard-parent/SKILL.md`. Check the examples against the tested delivery
      rules, including why a message already handed to Pi can still appear after a read.
- [x] 1.5 In `src/index.ts`, keep pending notice data instead of capturing a function per notification. Share delivery
      with immediate notices. Use `test/contracts.test.ts` to verify read suppression, visibility at both checks,
      settlement and retirement still behave as in 1.2–1.3.

## 2. Provide graceful cleanup for an owned child

- [x] 2.1 Add validated shutdown and normal-exit signaling to `src/bridge.ts`, `src/child.ts` and the parent binding in
      `src/runtime.ts`. Update typed peers and the fake Pi harness. Use the existing bridge and child-adapter tests to
      verify orderly shutdown, completion acknowledgement, pending replies, and rejection of stale or malformed signals.
      Confirm reload, resume and disconnect alone do not confirm exit.
- [x] 2.2 Implement and verify Herdr core first (primary target). In `src/herdr.ts`, use bounded `terminal.get` checks
      through `hc connect` after graceful shutdown. Require the expected address, `shepard.task` label and `finished`
      state. In `test/runtime.test.ts`, cover delayed exit, a live terminal at timeout, missing data and wrong identity.
      Assert automatic cleanup never calls `terminal.kill` or the TUI CLI. Core verification requires no TUI
      installation.
- [x] 2.3 Test the bounded TUI foreground check in `src/herdr.ts` offline. In `test/runtime.test.ts`, inject a fake
      Herdr command with synthetic `pane process-info` responses. After graceful shutdown, verify that only the owned
      pane closes, never the tab, and only when its shell is the sole foreground process. Assert no closure on a new
      foreground job, missing evidence, wrong pane or timeout. Live TUI behavior remains unverified and is not required
      for acceptance.
- [x] 2.4 Connect the checks to owned child disposal and closure recording in `src/runtime.ts`. Exercise native and
      endpoint failures, concurrent explicit close, binding replacement and parent retirement in the existing runtime
      tests. Verify diagnostics, immutable results, confirmed `open` state, retained history and no premature teardown.
- [x] 2.5 Document native evidence and the manual recovery path in `README.md`. Check that the text distinguishes the Pi
      shutdown request, verified native closure and explicit close for each host.
- [x] 2.6 In `test/runtime.test.ts` and `test/workflow.test.ts`, trigger automatic cleanup through completed workflows,
      not private calls on direct children. Observe native calls, diagnostics and task state instead of private cleanup
      bookkeeping. Remove the redundant duplicate-start check in `src/runtime.ts` and tracking used only by that check
      or the tests. Keep retirement joins and coordination with explicit close. Verify one cleanup attempt per eligible
      child, the cases in 2.2–2.4 and direct-child isolation.
- [x] 2.7 In `test/runtime.test.ts`, wait for the replacement itself to become ready before releasing a held probe or
      pane close. Verify the original binding cannot satisfy the wait and a failed close leaves the replacement usable.
- [x] 2.8 Bound concurrent automatic probes and pane closes across workflows in `src/runtime.ts` and `src/herdr.ts`.
      Hold native commands open across two workflows with more completed children than the shared limit. Verify peak
      concurrency stays bounded, waiting work proceeds as capacity returns, and results, new assignments and explicit
      controls remain available. Recheck ownership before handoff and start no new command after retirement or expiry.
- [x] 2.9 Reduce repeated observations within the original 35 seconds. Reuse the clock and timeout mocks in
      `test/runtime.test.ts` to verify a prompt first check, longer intervals later and no budget reset after waiting
      for capacity. Check that ordinary timeouts reach the parent operator's UI with the child ID, without a model turn,
      forced close or false closure record. Check the operator guidance from 2.5 against the shared limit, timing and
      accepted TUI evidence.
- [x] 2.10 In `src/runtime.ts`, distinguish native results from record updates during retirement. In runtime tests,
      retire with an automatic pane close in flight and separately with a probe that fails independently. Verify the
      existing diagnostic path reports a confirmed but unrecorded close or the actual failure, not mere cancellation.
      Check that retirement joins the work without publishing to a retired or replacement session.

## 3. Apply the workflow retention policy

- [x] 3.1 Load `retainChildren` in `src/catalog.ts`. In `test/catalog.test.ts`, verify omission defaults to false, both
      booleans are accepted and discovery diagnoses a present non-boolean.
- [x] 3.2 In `src/runtime.ts`, initiate cleanup only after successful result recording. Extend `test/workflow.test.ts`
      and `test/runtime-fixture.ts` to hold cleanup open while reading a valid `FAIL` report. Check default and explicit
      false, handled child failures, late admissions, hidden children, sibling cleanup after one failure and isolation
      from direct agents, other workflows, undispatched tasks and already closed resources.
- [x] 3.3 Verify in workflow tests that opt-out permits live follow-up, closed children reject guidance, and workflow
      stop, execution failure, invalid output, failed recording and replay never initiate automatic shutdown.
- [x] 3.4 Update the workflow and retained-session guidance in `README.md`, both Shepard skills and the child tool
      description. Check that they describe the default, the installed export, unchanged direct sessions and the
      difference between a failing verdict and failed execution.
- [x] 3.5 Remove the execution runtime and its fixture from `test/catalog.test.ts`. Use the existing catalog fixture to
      check discovery and named lookup for the cases in 3.1, including rejection of an explicitly undefined export.
- [x] 3.6 In `test/workflow.test.ts`, use the existing workflow fixture to invoke a definition with a non-boolean
      `retainChildren`. Verify that invocation fails, the workflow function never runs, no task is created and no child
      launches.

## 4. Verify integration

- [x] 4.1 Use the project test, build and lint runners configured in `.config/tools.toml` (`pnpm test`,
      `pnpm run check`, `pnpm run lint`). Run `openspec validate workflow-process-cleanup --strict`. Verify all checks
      pass, including existing admission, cancellation, branch navigation and explicit close tests.
- [x] 4.2 Repeat 4.1 after the corrections. Inspect the diff to confirm the unnecessary responsibilities in 1.5, 2.6 and
      3.5 were removed, not moved elsewhere or replaced with equivalent scaffolding.
