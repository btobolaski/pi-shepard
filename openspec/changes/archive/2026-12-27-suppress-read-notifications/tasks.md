# Tasks

## 1. Suppress direct child notices after a successful read

- [x] 1.1 In `src/runtime.ts`, mark outcome announcements at `finish` for direct children and workflows. In
      `src/index.ts`, defer those notices through the existing pending map. Verify that workflow step outcomes do not
      notify the parent and that a direct child finishing outside a parent run requests an immediate follow-up.
- [x] 1.2 In `src/index.ts`, consume pending notices for each terminal detail successfully returned by `shepard_wait` or
      `shepard_inspect`. Verify that reading one task leaves unrelated pending notices intact.
- [x] 1.3 In `test/contracts.test.ts`, reuse the workflow notice cases for direct children. Check Pi handoffs before and
      after settlement for inspect and wait separately, including a wait spanning completion. Verify zero outcome
      notices when all results are read and one per unread visible task otherwise. Cover completed, failed and stopped
      children, a concurrent workflow, cancelled reads and control results that do not count as reads.
- [x] 1.4 Run the same branch, shutdown and runtime replacement cases for direct children and workflows. Verify no
      handoff when the reference is absent at settlement or the runtime has retired, and no replay on return.
- [x] 1.5 Adapt the busy-parent mixed-batch test to retain the immutable response and history checks while verifying
      that inspection suppresses the outcome notice. In a separate case using the same fixture, leave the outcome unread
      and verify that post-task progress uses `nextTurn`, a question immediately requests `followUp` with its question
      ID and the outcome still requests its own follow-up at settlement.
- [x] 1.6 Extend the multi-task wait case to return `reason: question` alongside a terminal direct child detail. Verify
      that only returned terminal IDs lose their pending outcome notices and the question remains answerable.
- [x] 1.7 Update `README.md` and `skills/pi-shepard-parent/SKILL.md`. Check both describe the same read and handoff
      rules for direct children and workflows, without promising recall or requiring an extra acknowledgement.

## 2. Verify the integrated change

- [x] 2.1 Run the configured build, test and lint tools and `openspec validate suppress-read-notifications --strict`.
      Confirm type checking, the full test suite (including workflow notification and branch visibility cases),
      formatting and strict validation all pass.
