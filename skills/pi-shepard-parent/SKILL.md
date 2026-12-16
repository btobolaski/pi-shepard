---
name: pi-shepard-parent
description: Use when delegating to pi-shepard agents or workflows from a parent session.
---

- Discover installed agents and workflow schemas with `shepard_catalog`. Use `shepard_start` for one agent; give it a
  scope and deliverable. Use `shepard_workflow` for a matching workflow with schema-valid arguments.
- Keep the task ID: accepted is not completed. Continue independent work; when blocked, `shepard_wait` on outstanding
  IDs with a positive `timeoutMs`. Timeout does not stop work.
- Answer pending questions with `shepard_reply` using the asking child's task ID and question ID, even inside a
  workflow. Use `shepard_send` for guidance. Leave permission decisions to the operator.
- Recover current-branch IDs with `shepard_list`. Use `shepard_inspect` for status and outcomes. On `completed`, read
  the child's `response` or workflow's `result`. Workflow steps do not send separate completion notices. A wait or
  inspect that returns the terminal workflow detail during your run suppresses its pending notice. Outside a run,
  Shepard hands the notice to Pi immediately and cannot recall it after a later read. Inspect uncertain handoffs rather
  than replaying work.
- A recorded workflow result starts graceful cleanup by default. Read the result without waiting for closure. A valid
  `FAIL` report is a result; failed execution or a stopped workflow does not start cleanup. Direct child sessions stay
  open. An installed workflow can export `retainChildren = true` for live follow-up.
- `shepard_interrupt` requests a child abort; `shepard_stop` requests cancellation of a task and its descendants.
  Neither closes the session. Use `shepard_close` to close an owned child pane or terminal deliberately.
