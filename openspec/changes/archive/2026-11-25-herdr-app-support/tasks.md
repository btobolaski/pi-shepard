# Tasks

## 1. Detect the host and launch interactive Pi

- [x] 1.1 Extend parent detection at the native adapter seam in `src/herdr.ts`. Use a labeled case table for core only,
      TUI only, both (core wins), empty core ID with valid TUI, and neither/partial TUI in the existing
      integration/runtime tests. Assert invalid identity fails before bridge allocation and catalog access stays
      host-independent.
- [x] 1.2 Reuse the existing Pi argv, instruction snapshot, binding and permission environment for the bounded core
      launch. In the existing integration tests assert the program, argv, cwd, parent, env, task label, no wait/notify
      or Desktop placement, and no assignment prompt. Confirm TUI commands and busy-retry tests are unchanged. Update
      README's Install and Interactive startup sections: prerequisites, precedence, core grouping and TUI-only tab
      guarantees. In Install, name the required `hc connect` / `terminal.run` interface and the version verified during
      implementation.
- [x] 1.3 Verify the core reply and ownership boundary: exercise valid launch, finished/pending spawn, missing or wrong
      address/parent/label, missing executable, native errors, timeout and retirement during launch. Assert no
      duplicate, fallback, accidental dispatch or automatic closure; report known references without logging the
      binding.

## 2. Preserve task identity and controls on both hosts

- [x] 2.1 Make the tagged child resource the only representation in task detail and history. Remove TUI aliases and the
      pane-pair reader. Test both kinds round-trip with identity and open state unchanged, including after close; a
      pre-acquisition child round-trips without a resource. Reject records containing either old pane field (even
      without a tagged resource), malformed resources, and resources on workflows.
- [x] 2.2 Verify live and recovered close using current-format child records on both hosts. Assert routing by recorded
      kind and verified ownership, with identity retained on confirmed close. Test a verified finished terminal,
      mismatched or absent ownership, coalesced closes for the same task and resource, acquisition after close, and
      failure without a false closed observation. Add one concurrent-close regression: select core B and close both a
      task recovered from core A and a new task on B, each recorded as terminal `t7`. Confirm B's successful close only
      for B; A must report unconfirmed ownership and must not record closure. Confirm stop/interrupt still use Pi and
      native history survives close.
- [x] 2.3 Use existing runtime/contract tests to cover direct and queued workflow children on core with distinct
      addresses, current readiness before a single assignment, surfaced permission/startup failures and unchanged
      explicit completion. Check the same TUI paths still create separate no-focus tabs in their captured workspace.
      Check README's Interactive startup and native semantics, Parent tools, and Native history and recovery limits
      sections for both hosts' placement, child-only tagged resource, close routing, and replay rejection of old pane
      fields. Distinguish request-level test evidence from Desktop sidebar rendering.

- [x] 2.4 Make `shepard_close` fail the caller when joined IPC cleanup fails, even after confirmed closure or valid
      resource-less relinquishment. Report both causes when native close and cleanup fail. Preserve per-caller results,
      branch visibility, retirement, same-task/resource coalescing, relinquished admission and immutable outcomes. Fix
      late acquisition obscuring the existing pending-abort explanation in live and replayed detail.
- [x] 2.5 Test native success, valid resource-less relinquishment and native failure with successful and failed cleanup.
      Assert each caller's detail or failure causes separately from inspected state. When a retry confirms closure while
      the first failed caller awaits cleanup, check both retry cleanup outcomes: inspection still shows `open: false`.
      Regress the reproduced ordering: stop before acquisition, request an unacknowledged interrupt, receive the late
      resource, confirm close, then inspect and replay. Both views must retain the pending interrupt, unknown activity,
      and its explanation alongside the confirmed resource state.
- [x] 2.6 Correct the README's parent-tool guidance: a successful close result requires successful joined cleanup;
      native and cleanup failures report their respective causes to the caller. Explain how to inspect the latest state
      even after a failed call, including confirmed closure and resource-less relinquishment. Check the guidance against
      the regression results.

## 3. Automated verification

The broader live core/Desktop smoke test (former task 3.1) was withdrawn, not passed. It is not a completion
prerequisite.

- [x] 3.2 Run `pnpm test`, `pnpm run check`, `pnpm run lint` and `openspec validate herdr-app-support --strict`. Confirm
      both launch paths pass without installing the other host for normal use.

## Workflow follow-up

- After implementation and verification, run `openspec-auto-review` for this change before reporting implementation
  complete.
