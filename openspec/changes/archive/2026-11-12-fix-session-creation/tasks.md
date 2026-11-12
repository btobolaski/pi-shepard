# Tasks

## 1. Replace shared native pane acquisition

- [x] 1.1 In `src/herdr.ts`, replace the parent-pane split with `tab create`, preserve cwd/no-focus/binding/permission
      environment and managed-parent preflight, validate `result.root_pane.pane_id`, claim it before agent start, and
      keep existing pane-close ownership. Update `test/integration.test.ts` to verify the exact creation/start/close
      sequence, ownership-before-start, native configuration arguments, and distinct returned root panes across repeated
      opens with no split command or parent-pane target; run those adapter tests.
- [x] 1.2 In the same existing integration suite, use one parameterized test for missing/non-string root pane IDs;
      verify both exercise the same rejection branch before ownership or agent start. Cover rejected tab creation with
      no fallback and agent-start failure after ownership without automatic close. Retain unmanaged-parent rejection
      coverage and verify valid acquisition remains owned if startup rejects.
- [x] 1.3 Update the late-acquisition reload/quit fixture in `test/contracts.test.ts` to the tab response and command.
      Run both cases and verify retirement claims the late root pane diagnostically but sends no agent-start/close
      command, appends no new branch facts, and preserves the recorded outcome.
- [x] 1.4 Update `README.md` Install prerequisites with the required Herdr tab-create surface, and startup guidance with
      one native tab per child, preserved focus, and switching to native interfaces for activity inspection and
      approvals. Clarify close guidance: ownership stays pane-scoped; closing a root pane may remove its tab natively,
      but Shepard neither cleans up empty tabs nor closes other panes. Check the text against the adapter and CLI
      contract; do not promise minimum terminal dimensions, auto-focus, or automatic tab cleanup.

## 2. Verify integrated behavior

- [x] 2.1 Run the configured test, build/typecheck, and lint tools (`pnpm test`, `pnpm run check`, `pnpm run lint`);
      verify existing direct/workflow execution and lifecycle tests pass without changing their ownership or permission
      semantics. Run `openspec validate fix-session-creation --strict` and resolve in-scope errors.

## Workflow follow-up

- After all implementation and verification checkboxes above are complete, run the required `openspec-auto-review`
  workflow for this change. Auto-review is a required completion gate, not a tracked implementation task that its own
  verifier must find complete.
- Resolve approved in-scope findings and follow the project's rerun rules. Do not report implementation complete until
  all required reviews finish without unresolved blocking findings.
