# Design

## Context

Before this change, `shepard_start` and `ctx.run` accepted only `agent` and `prompt` as child launch inputs. Shepard
neither set a Pi session name nor recorded one with the task. After compaction, the parent could list task IDs but could
not match them to session names.

With this change, direct starts require a name. Workflow steps can supply one or default to the installed agent key.
Shepard records the validated `initialName` with the task ID at acceptance and uses it when Pi starts. The parent can
recover that pair even if the operator later renames the session.

## Goals / Non-Goals

**Goals:** Give each child a native Pi session name and let the parent recover the original name alongside the task ID
on the active branch, including while queued and after compaction or cold recovery.

**Non-Goals:** No name-based routing or search infrastructure, Blackhole integration, Herdr renaming or configuration
changes. No name synchronization, reload hook or other session-name lifecycle management.

## Decisions

1. **Check direct names before coercion.** Require `name` as a string in the closed `shepard_start` schema. Pi can
   coerce values before execution. Use `prepareArguments` on this tool only to reject a non-string `name` in the
   supplied JSON before coercion. Otherwise pass the arguments through unchanged. Leave missing fields and extra keys to
   Pi. JSON values are stable. A trusted extension can instead pass a getter whose value changes between preparation and
   validation. Protecting against that behavior is outside this tool's contract.
2. **Resolve a workflow name within admission.** Type the input as `name?: string | undefined` so explicit `undefined`
   works even with `exactOptionalPropertyTypes`. Keep the input restrictions. Invalid or duplicate step keys throw
   synchronously. Once the key is reserved, errors reading or validating step input (including getters and property
   enumeration) and launch failures before child creation reject the tracked admission promise. Stop at the first input
   error without evaluating later properties. Capture the agent key once for validation and selection. If name
   resolution is reached, read `input.name` exactly once by standard JavaScript property lookup, including inherited
   values. Track admissions even when ignored. A rejected attempt consumes its key but produces no child or outcome.

   Only a missing or `undefined` workflow name selects the default. Resolve the installed agent first in this case, then
   use its key, not the raw input, step key or prompt. Otherwise an invalid agent such as `-bad` could produce a
   session-name error instead of the catalog diagnostic. Never default `null` or a missing direct name.

3. **Validate once before acceptance.** Use the shared `parseSessionName` parser for both paths. Reject non-strings,
   unpaired UTF-16 surrogates (`String.prototype.isWellFormed`), controls and line breaks before trimming. Do not
   replace invalid input: valid supplementary characters and literal U+FFFD must survive unchanged. Trim once and reject
   empty or `-`-prefixed results. Pi scans raw arguments for `--offline` before normal parsing. Report failures against
   `name` before saving a task. Do not add byte or display-width limits.
4. **Record the accepted value, not the current title.** Use the same branded `SessionName` for the queued launch and
   the child's immutable `initialName` in the first `shepard.task.v1` state and all subsequent child states. Return
   `{taskId, initialName}` from `shepard_start` at acceptance. Keep `shepard_workflow` and `ctx.run` results unchanged.
   The workflow invocation's own `name` still identifies the workflow definition.

   Extend child state and replay validation with an optional field for legacy history. Check present values against the
   same name rules without repairing or normalizing stored data. Leave an absent field absent. Use existing branch
   replay and child details. Include recorded names in `Runtime.summaries()` so `shepard_list` and the bounded
   `before_agent_start` reminder use the same visible records. No separate index, lookup by name or history backfill.

5. **Set the Pi name only at launch.** Require `SessionName` in `ChildResource.launch` and `NativeAdapter.open`. Pass
   `--name` and one value alongside `--session-id` on core and TUI, reusing the argument list for retries. Dispatch the
   assignment only over the bridge after readiness. Do not change binding `agentName`, permission identity, resource
   ownership or Herdr targets. Pi manages later renames; Shepard neither reads them back nor reapplies the initial name.

## Risks / Trade-offs

- Names may repeat or differ from live titles. Use `taskId` for all operations and `parentTaskId` for workflow links.
  The
  [stock herdr-app helper row](https://github.com/herdrdev/herdr-app/blob/v0.1.21/defaults/mods/sheet-side/agents.js#L244)
  can still show `Pi` because it does not use the title.
- Names appear in process arguments, Pi metadata, parent history and reminders. Ask for short, non-sensitive labels, not
  prompt text. Keep existing diagnostics and redaction rules.
- Native argument limits depend on the host and the rest of the launch command. A very long name can cause `E2BIG` after
  acceptance, even after TUI pane acquisition. Treat this as an ordinary startup failure, not invalid input. A fixed
  name length would not guarantee a successful launch.
- Longer summaries can reduce the number of rows in a reminder. Keep the existing bound, task count and inspection
  reference. Use list and inspect for full records, not a larger reminder.

## Migration Plan

Update direct callers for the required input and expanded result. Existing valid `ctx.run` calls need no changes. A
synchronous `try/catch` around an unawaited call no longer catches step-input errors. Await the step inside `try/catch`
or attach a rejection handler. Await or return required steps, individually or through a combined promise, so their
rejections propagate.

Read legacy child states without `initialName` as written. Do not migrate them or infer a name from the agent, prompt or
live Pi session.
