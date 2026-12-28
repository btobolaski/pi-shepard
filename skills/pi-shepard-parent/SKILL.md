---
name: pi-shepard-parent
description: Use when delegating to pi-shepard agents or workflows from a parent session.
---

- Discover installed agents and workflow schemas with `shepard_catalog`. For one agent, call
  `shepard_start({agent: "reviewer", name: "Check parser tests", prompt: "Review the new tests."})`. Give the prompt a
  scope and deliverable. Use a short, non-sensitive, well-formed Unicode name: no line breaks, control characters, blank
  strings or leading `-` after trimming. The stock herdr-app sidebar can still label a nested helper `Pi`.
- Use `shepard_workflow` for a matching workflow with schema-valid arguments. In `ctx.run(key, {agent, prompt, name?})`,
  admission reads `name` once, including inherited values. Only a missing or `undefined` name defaults to the selected
  installed agent key.
- Direct acceptance returns `{taskId, initialName}`, not completion. Pass only the task ID to ID-only tools. Continue
  independent work; when blocked, `shepard_wait` on outstanding IDs with a positive `timeoutMs`. Timeout does not stop
  work.
- Blocking questions request a follow-up immediately. Use `shepard_reply` with the asking child's task ID and question
  ID, even inside a workflow. Progress goes to the next turn without starting one. Use `shepard_send` for guidance.
  Leave permission decisions to the operator.
- Recover current-branch names and IDs from reminders or `shepard_list`. Initial names can repeat and do not change
  after Pi renames the session; legacy records have no name. Use the task ID for `shepard_inspect` and controls. On
  `completed`, read the child's `response` or workflow's `result`. Each unread, visible direct child or workflow outcome
  requests a follow-up at parent settlement, or immediately outside a run. A successful wait or inspect suppresses the
  notice for each terminal detail it returns before handoff. Task lists, controls, cancelled reads and nonterminal
  details do not count. Shepard does not recall or replay notices. Workflow steps do not send separate outcome notices.
  Inspect uncertain handoffs rather than replaying work.
- Direct child sessions stay open after completion. Even idle sessions use system resources until closed. After you read
  the outcome, use `shepard_close` with the child's task ID to close its pane or terminal when no one needs live
  follow-up.
- A recorded workflow result starts graceful cleanup by default. Read the result without waiting for closure. A valid
  `FAIL` report is a result; failed execution or a stopped workflow does not start cleanup. An installed workflow can
  export `retainChildren = true` for live follow-up.
- `shepard_interrupt` requests a child abort; `shepard_stop` requests cancellation of a task and its descendants.
  Neither closes the session.
