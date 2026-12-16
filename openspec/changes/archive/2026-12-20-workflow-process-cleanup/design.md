# Design

## Context

`Runtime.finish` records a terminal task, wakes observers and announces it regardless of ownership. `src/index.ts` turns
that announcement into a Pi follow-up. Pi can hold it until after the parent has used the wait result. Changing how Pi
batches messages would reduce turns but still deliver stale information. See `proposal.md` for the example.

Child completion also precedes native settlement: `shepard_complete` must receive its bridge reply before it can ask Pi
to end the turn. The existing explicit close can tear down that bridge and kill a live core terminal. It is not a
graceful shutdown operation.

## Goals / Non-Goals

**Goals:** Make the workflow the parent-facing unit of completion. Preserve the existing result, question, branch and
admission contracts. Use Pi to end the session and Herdr to confirm or remove only its owned resource.

**Non-Goals:** No new tool, durable notification queue, read receipt protocol, automatic retry after restart, change to
direct-agent retention or interpretation of workflow-specific verdicts. Explicit close remains an operator decision.
This revision does not change platform support, compatibility with mutable workflow exports or Pi's shutdown timing
after manual compaction.

## Decisions

### Decide whether to send before Pi owns the message

At the terminal transition, skip only the announcement for a child with `parentTaskId`. Keep recording, observer
wakeups, admission and `ctx.run` unchanged. Do not filter by status in the general notification path: post-task
questions can carry that same status. Pass workflow identity to the parent adapter separately from the public payload.

Keep pending terminal workflow notice data by task ID in the live parent adapter between `agent_start` and
`agent_settled`. Use the same delivery behavior for deferred and immediate notices rather than capturing a sender per
notice. Outside a run, hand off immediately. Use settlement, not `agent_end`, because Pi can continue through queued
work and retries. Do not defer solely because `isIdle()` is false: manual compaction need not emit settlement.

- When `shepard_wait` or `shepard_inspect` successfully builds a tool result, remove only the terminal workflow IDs in
  its returned structured detail. Check all returned tasks, not the wait reason or input list. Text truncation does not
  remove structured detail. Do not count internal reads, summaries, cancelled calls or reads of running tasks.
- At settlement, drain the remaining notices through the existing best-effort follow-up path. Check visibility when
  accepting each notice and again at handoff. Clear pending state on parent shutdown or replacement. Already submitted
  messages are Pi's; neither suppress nor replay them later.

This covers a workflow that finishes before the parent calls inspect as well as one that releases an active wait.
Checking only for a waiter at completion misses the former and can drop an unread result if a wait fails.

### Start cleanup after the recorded result, not at step completion

Validate the optional `retainChildren` export in `Catalog.loadWorkflow`, shared by lookup and enumeration. Reject a
present non-boolean and default omission to false. Keep this on the installed definition, not `ctx.run`, invocation
arguments or a global setting: the workflow author knows whether later dialogue is part of the workflow.

In `executeWorkflow`, use the owned child IDs from the final drain, not a public branch-filtered list. Only after the
required `completed` record succeeds, start independent cleanup for dispatched children with open resources unless
retained. Include handled failures; skip never-dispatched, already closed or explicitly closing children. Never run this
from a generic `finally`, stop, cold replay or an individual child's completion. Return the recorded result to readers
immediately. Isolate each cleanup error from workflow failure handling and from sibling cleanup.

### Separate orderly shutdown from native closure

Use a private, validated child bridge request to call interactive Pi's `ctx.shutdown()`. Pi defers exit while a turn is
running. Keep the binding available for the completion acknowledgement, pending replies and native teardown. Use a typed
indication from the same binding's normal `session_shutdown` path, not parsing the existing failure text. Exclude reload
and resume. A request return, exit hook or socket close alone is not proof of exit.

Completed assignments release their slots, so admission cannot bound the number of children awaiting cleanup. Limit
concurrent automatic Herdr commands per parent across workflows, counting both probes and pane closes. Keep this limit
independent of admission, result delivery and explicit controls. It needs no public setting, persistent queue or
recovery service.

Keep one 35-second observation budget per child from the start of cleanup, including the wait for the quit indication,
command capacity, probes and delays. Check promptly after quit, then space out repeated checks if native state lags.
Recheck authority and the remaining budget after waiting for capacity. Stop on uncertain identity, replacement,
retirement or expiry. A pane close handed off within budget keeps its normal command timeout. The observation budget
does not guarantee termination of an unresponsive helper.

- **TUI:** Herdr 0.9.5 exposes `pane process-info --pane <id>`. Require the matching owned pane, a known shell PID, the
  shell's foreground group and only that shell in the foreground before issuing `pane close` for that ID. Do not use
  agent `done`, a missing process list or a tab-wide close. Treat another job or incomplete evidence as unsafe. With the
  current binding's quit indication, this check suffices for closure. It cannot exclude a suspended Pi process; no
  additional process monitoring is required.
- **Core:** Reuse `terminal.get` and the existing address, task label and state checks. A verified `finished` terminal
  already counts as closed. Never route automatic cleanup through the live `terminal.kill` branch of explicit close.

Reuse the existing per-task/resource close ownership, confirmed-state update and child disposal paths, not the public
control wrapper. Recheck ownership and open state before a native handoff. An explicit close retains its own semantics
and error reporting, even if it races the graceful request. Do not let an automatic observation stand in for an explicit
close of a live resource. Join already-started operations on retirement; start no new native action then. Distinguish
native confirmation from permission to record it. If retirement prevents recording a confirmed close, report that the
resource closed but its record is stale. Report independent native failures even if cancellation also occurred. Do not
write to a retired or replacement session.

Use the existing parent UI diagnostic channel for shutdown, native and endpoint errors, including ordinary observation
timeouts. Identify the child and cause without starting a model turn or adding diagnostic retention. Do not publish
hidden task facts. Keep the recorded resource open unless closure is confirmed. Release the private endpoint after
confirmed shutdown even if subsequent pane closure fails. Do not tear down a live child on an observation timeout.
Preserve outcomes, history and snapshots; use explicit close for unresolved resources.

## Risks / Trade-offs

- Pi already owns a follow-up when an idle parent later inspects the result -> document the handoff boundary, not an
  exactly-once delivery guarantee.
- A slow exit or unavailable native evidence can leave a resource open -> report uncertainty and keep manual control.
  TUI process inspection and close are separate operations, not an atomic reservation against operator input.
- A workflow needs live discussion after success -> opt out before upgrading; a saved transcript is not a live session.

## Migration Plan

Review installed workflows for post-result interaction and add `export const retainChildren = true` where needed. Deploy
matching parent and child extension versions for new runs. An unavailable shutdown operation must fail safely, not
trigger a forced close. To roll back, restore the previous extension for new runs. No history migration is needed;
rollback does not reopen sessions already closed.
