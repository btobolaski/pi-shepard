# Proposal

## Why

Operators need to distinguish open Pi sessions. After context compaction, the parent also needs to match an assignment
to its task ID. Pi's current session name alone cannot do that: the operator can rename a session, and a queued child
may not have started. Keep the initial name with the task from acceptance.

## What Changes

- **BREAKING**: Require `name` in `shepard_start({agent, name, prompt})`. Return `{taskId, initialName}` on acceptance,
  not completion. `agent` still selects the installed definition.
- Accept `name?: string | undefined` in `ctx.run` inputs. When admission reaches `name`, read it once using normal
  JavaScript property lookup, including inherited values. Only a missing or `undefined` name defaults to the selected
  installed agent key.
- Validate and trim names before child creation. Reject malformed Unicode. Use the same `initialName` for Pi startup and
  the child's native Shepard history, even if the child must queue.
- Show `initialName` with the task ID in child summaries, details and existing bounded parent reminders. Recover it
  after compaction or restart. Leave it absent on legacy records and unchanged after an operator rename.
- Allow duplicate names without suffixes. Keep task-ID addressing, branch visibility and workflow outcomes unchanged. Do
  not rename Herdr resources or change the user's layout. Stock herdr-app helper rows can still say `Pi`.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `delegation`: Return the accepted name and recover child names alongside their task IDs.
- `workflows`: Resolve optional names consistently and report step-input and pre-creation launch errors through
  admission promises.
- `configured-execution`: Validate names and set them at native Pi startup without changing execution policy or
  identity.

## Impact

Direct callers must supply a short, non-sensitive name such as `Check parser tests`. Update the tool, workflow context,
shared launcher, child records and views, existing tests, README and parent skill. Use Pi's existing session naming and
branch history. No new dependency, history migration or configuration change is needed.

Existing valid `ctx.run` calls need no changes. Invalid or duplicate keys still throw synchronously. After key
reservation, input errors now reject the returned promise. Workflows that relied on synchronous input errors must await
the step or attach a rejection handler. Await or return required steps so their rejections reach the workflow.
