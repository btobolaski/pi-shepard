# Tasks

## 1. Child completion reminders

- [x] 1.1 Add the assignment-scoped budget and native continuation in `src/child.ts`. Extend
      `test/child-adapter.test.ts` to verify the model-visible reminder and continuation, three attempts with no fourth,
      and normal idle reporting with the task still running and holding its slot. Verify manual guidance does not refill
      the budget and explicit completion still works.
- [x] 1.2 Reuse the existing adapter fixtures and group cases with shared setup. Verify that completion before the first
      reminder or during retries stops the loop, later interaction is unaffected, and pre-dispatch, error, abort,
      disconnect, and reload paths do not issue reminders. Check that neither pending native input nor a continuation
      requested by another handler spends a reminder. Use the fixture's recording failure to check that a rejected
      completion on a live connection leaves the budget unchanged. Keep the existing outcome and diagnostic assertions.
- [x] 1.3 Document the bound and the idle-but-unfinished result in the README. Clarify that reminders do not retry the
      parent's assignment or guidance. Verify that the README, child skill, and launch instructions still describe
      explicit completion as the only successful outcome.

## 2. Integration verification

- [x] 2.1 Run `pnpm test`, `pnpm run check`, `pnpm run lint`, and `openspec validate completion-retries --strict`.
