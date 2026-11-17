# Tasks

## 1. Bind new child tabs to the parent workspace

- [x] 1.1 In `src/herdr.ts`, capture `HERDR_WORKSPACE_ID` with the existing parent identity, reject absent/empty
      workspace values in the launch precondition with an actionable diagnostic, and append `--workspace <id>` to
      `tab create`. Preserve cwd, `--no-focus`, launch environment, ownership-before-start, busy handling, cancellation,
      and pane-scoped close. Update managed-parent caller fixtures in `test/integration.test.ts`,
      `test/runtime.test.ts`, and `test/contracts.test.ts`, plus the existing exact-command expectation; run `pnpm test`
      to verify those contracts.
- [x] 1.2 In the existing integration suite, verify repeated opens and two parent adapters target their own workspace by
      asserting each adapter's exact tab-creation command, without simulating visible-workspace state. Retain separate
      returned root panes, no-focus/cwd/environment arguments, early ownership, and exact pane close. Cover absent/empty
      workspace identity with otherwise valid parent identity: rejection mentions `HERDR_WORKSPACE_ID`, with no native
      command or ownership callback. Retain native creation rejection with no alternate-workspace fallback; run the
      suite.
- [x] 1.3 Extend the existing real-adapter direct/queued-workflow regression in `test/runtime.test.ts` to assert both
      tab-creation commands select the owning parent's workspace when admission releases. Run runtime and contract
      tests; retain existing late-acquisition, shutdown, busy-budget, cancellation, and first-outcome assertions
      unchanged.
- [x] 1.4 Update `README.md` managed-parent prerequisites and required Herdr command surface with `HERDR_WORKSPACE_ID`
      and `tab create --workspace <id>`. Describe direct/workflow child placement in the parent's existing workspace
      even while another workspace is visible, preserved focus, and explicit failure when identity is absent. Check the
      text against the adapter and delegation delta; do not promise workspace creation, tab movement, or topology
      tracking.

## 2. Verify integrated workspace routing

- [x] 2.1 Run the configured test, build/typecheck, and lint tools (`pnpm test`, `pnpm run check`, `pnpm run lint`),
      plus `openspec validate subagents-in-parent-workspace --strict`. Verify the full direct/workflow and lifecycle
      suites pass, `PaneAdapter` and model-facing interfaces are unchanged, and no task-history fields, test files, or
      dependencies were added.
- [x] 2.2 Perform one bounded operator-assisted smoke with the parent in workspace A and workspace B visible. Launch
      direct and workflow children, including a child delayed by admission; verify every new child tab lands in A, none
      in B, the visible workspace/focused tab stays unchanged, and existing panes are not split. Switch to A to inspect
      native child Pi interfaces. Record observations; if live supervision is unavailable, leave this check incomplete
      rather than substituting mocked results. Do not add a recurring acceptance harness.

  Smoke result (Herdr 0.9.5): the parent ran in `pi-shepard-simple` (`w1F`), with `pi-shepard` (`w9`) and its `impl` tab
  (`w9:tS`) focused. The direct child opened in `w1F:t4`. With admission limited to one child, the workflow child was
  queued until the direct child completed, then opened in `w1F:t5`. Both new tabs had one Pi pane; existing tab and pane
  counts were unchanged. The operator inspected both native Pi TUIs and confirmed focus stayed put during the launches.
  The temporary admission setting was removed.

## 3. Preserve the missing-workspace diagnostic

Task 2.1 describes the original routing implementation (`ca42435f`). This follow-up changes the internal adapter
interface, not the model-facing tools or workflow API. The smoke recorded in 2.2 remains specific to this change.

- [x] 3.1 Call `PaneAdapter.checkParent()` on the shared admitted-child path after the cancellation check and before
      `listen()`. Keep parent initialization and catalog access independent of it. Use the same validator in
      `Herdr.open()` so it also rejects invalid identity before side effects without preflight. Update the existing
      adapter tests and fakes for those boundaries. In `test/runtime.test.ts`, omit the workspace ID from an otherwise
      valid parent and arrange for listener setup to fail if reached. Verify the accepted task fails naming
      `HERDR_WORKSPACE_ID`, without attempting listener allocation, tab creation, or agent start. Run `pnpm test`,
      `pnpm run check`, and `pnpm run lint`; record the results before marking this task complete.

  Verification: the runtime regression reproduced `bridge directory unavailable` without the early preflight. The direct
  `open()` regression reached the tab command without the local guard. With both boundaries checked, `pnpm test` passed
  363/363; `pnpm run check`, `pnpm run lint`, and strict OpenSpec validation passed.

## Workflow follow-up

- After implementation and verification are complete, run the required `openspec-auto-review` workflow for this change.
  Review is a completion gate, not an implementation checkbox that its own verifier must find completed.
- Handle in-scope findings under the project's review-feedback and rerun rules. Do not report implementation complete
  with unresolved required verification or blocking findings.
