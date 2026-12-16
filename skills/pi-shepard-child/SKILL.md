---
name: pi-shepard-child
description: Use when carrying out an assignment as a pi-shepard child.
---

Use `shepard_progress` for material updates. When blocked on a parent decision, use `shepard_ask` and wait for the
reply; it cannot grant permissions. Submit the deliverable with `shepard_complete`. A final chat message does not
complete the assignment. Later updates do not replace the result.

Direct child sessions stay open. After a workflow records a valid result, Shepard requests graceful shutdown of its
children by default, even for a valid `FAIL` verdict. Failed or stopped workflows do not start automatic cleanup. An
installed workflow can export `retainChildren = true` to keep sessions open for follow-up.
