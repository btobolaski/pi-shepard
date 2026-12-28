# Tasks

## 1. Name direct and workflow children

- [x] 1.1 Require a string `name` in the `shepard_start` schema and tool description in `src/index.ts`. Attach Pi's
      `prepareArguments` only to this tool to reject supplied non-string names before coercion. Update existing direct
      calls. In `test/contracts.test.ts`, check that all three fields are required and `name` has type string. Check the
      registered hook directly: it rejects a non-string but passes missing names and strings through unchanged. Verify
      missing names and extra override keys still fail Pi's schema validation. For the coercion regression, reuse one
      in-memory `createAgentSession` as in `test/integration.test.ts`, with the registered `shepard_start` active and an
      assistant message in agent state. Use `executeTool` from `session.extensionRunner.createToolContext` to run Pi's
      preparation and validation, not just the handler. With valid `agent` and `prompt`, test the pairs `null`/`"null"`,
      `42`/`"42"`, `true`/`"true"` and `false`/`"false"` in one table. Each raw value must return `isError: true` with a
      `name` diagnostic before execution and create no task or launch. Each string must create a task and reach the
      launcher unchanged.
- [x] 1.2 Extend `WorkflowContext` in `src/types.ts` and the `ctx.run` allowed keys in `src/runtime.ts` with optional
      `name`. Default only omitted or `undefined` workflow names to the installed agent key. Keep both launch paths on
      the shared parser from `unknown` to a trimmed, branded `SessionName` before `Runtime.start` creates a task. In
      `test/runtime.test.ts`, test the parser once: reject non-strings, blanks, `"\nname"`, `"name\t"`, embedded
      controls and `"  --offline"`; accept and trim ordinary space padding. Check wiring separately: a blank direct name
      fails without a task or launch. In `test/workflow.test.ts`, verify omission and explicit `name: undefined` both
      launch with the installed agent key as the session name. Verify execution overrides still fail, and `null` and
      blank names reject the returned promise rather than throwing synchronously. The workflow can catch the `name`
      error with no child record, launch or fabricated outcome.
- [x] 1.3 Require `SessionName` in `ChildResource.launch` in `src/runtime.ts` and `NativeAdapter.open` in
      `src/herdr.ts`. Add `--name` and its value to the shared Pi arguments. In existing runtime tests, submit
      `"  Check parser tests  "` through direct and workflow starts and assert the adapter receives
      `"Check parser tests"` after queuing. Verify default names and concurrent duplicate names with independent task
      IDs, session IDs, controls and outcomes.
- [x] 1.4 In `test/integration.test.ts` and `test/runtime.test.ts`, check that `--name` is followed by the single
      argument `"Check parser tests"` on core and TUI, including retries. Verify unchanged Herdr targets, ownership
      labels, binding and permission identity. Verify the assignment still goes through the bridge, not argv.
- [x] 1.5 Update `README.md` and `skills/pi-shepard-parent/SKILL.md`. Add `--name` beside `--session-id` in the README's
      interactive startup section. Check the flags and signatures against the launcher, tool and workflow contracts.
      Show a short, non-sensitive direct name, explain the workflow default, validation and duplicates, and distinguish
      Pi session names from stock herdr-app helper labels.

## 2. Verify direct and workflow launches

- [x] 2.1 Run the project's `check`, `test` and `lint` scripts and strict OpenSpec validation for `subagent-names` to
      verify the launch behavior in section 1.

## 3. Validate Unicode and resolve workflow names

- [x] 3.1 In `src/types.ts`, reject malformed Unicode in `parseSessionName` before task creation. Keep the existing
      whitespace, control, line-break and dash rules. In `test/runtime.test.ts`, cover lone high and low surrogates, a
      valid supplementary character and literal U+FFFD. Verify malformed input creates no child record or launch and
      valid characters reach the launcher unchanged.
- [x] 3.2 Declare `name?: string | undefined` in `WorkflowContext`. In `src/runtime.ts`, capture the selected agent key
      once. Read `input.name` once by normal property lookup inside tracked admission. Default only missing or
      `undefined` workflow names to the resolved agent key. Preserve key reservation, allowed inputs and admission
      accounting. In `test/workflow.test.ts`, check inherited valid, null and invalid values, a changing inherited
      getter, a changing agent getter with an undefined name, and an invalid agent key without a name. Expect the
      catalog diagnostic for the invalid key. Verify a throwing getter rejects the returned promise without a child,
      launch or outcome. Check key reuse fails and ignored rejections do not bypass outstanding admissions or child
      outcomes.

## 4. Retain and recover the accepted name

- [x] 4.1 In `src/types.ts` and `src/runtime.ts`, persist the same validated `initialName` used for launch in every new
      direct and workflow child state from queued acceptance onward. Preserve it across transitions independently of Pi
      renames. Validate recorded names on replay; accept legacy absence without migration or substitution. In
      `test/runtime.test.ts`, compare the initial and later records with the launch values for direct and workflow
      children, then replay those records and check the original name/ID pairs.
- [x] 4.2 Return `{taskId, initialName}` from `shepard_start` in `src/index.ts`. Include recorded names in child
      summaries and details, including the summaries used by the existing bounded parent reminder. Preserve workflow
      invocation results, `ctx.run` outcomes, task-ID routing and branch visibility.
- [x] 4.3 In `test/contracts.test.ts`, verify the trimmed direct result and recover direct and workflow name/ID pairs
      via list, inspect and reminders after native compaction and cold replay. Include distinct names, duplicate names
      with distinct IDs, a defaulted name, a legacy child with no name and an abandoned branch. Check malformed stored
      names fail replay. Retain reminder bounds, task count and inspection reference under truncation.
- [x] 4.4 Update the tool description, `README.md` and `skills/pi-shepard-parent/SKILL.md` for validation, workflow
      lookup and defaults, the accepted result and name-to-ID recovery. Explain legacy absence, non-unique initial
      names, operator renames and why callers still use task IDs.

## 5. Verify launch arguments and name recovery

- [x] 5.1 In `test/contracts.test.ts`, replace repeated coercion-test list scans with one final check of accepted IDs.
      Retain Pi preparation and validation for all four raw/string pairs, per-call errors, execution counts and launch
      checks.
- [x] 5.2 In `test/runtime.test.ts`, use different padded names for the direct and queued workflow children on both core
      and TUI. Keep the separate duplicate-name test. Check Pi's `parseArgs` results for `name` and `sessionId` against
      each expected trimmed name and child session ID. Check every launch argument for assignment text and verify each
      assignment arrives once through the bridge only after startup and readiness.
- [x] 5.3 Keep the TUI target and pane checks in `test/runtime.test.ts` but leave the full command header assertion to
      `test/integration.test.ts`. In retry tests, check the initial name once per launch and compare each later
      attempt's full argument list to the first.
- [x] 5.4 Run `check`, `test`, `lint` and `openspec validate subagent-names --strict` for the full change. Use automated
      checks; no manual rename-and-reload smoke test or installed workflow edits are required.
