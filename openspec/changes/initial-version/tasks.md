# Tasks

Implementation has not started. Implement the three capability specifications using the approach in `design.md`.

## 1. Package, configuration, and verification foundations

- [ ] 1.1 Create the TypeScript Pi package, declared runtime/peer dependencies, lockfile, and package entry; verify
      clean dependency installation, type checking, and Pi's documented package loading path.
- [ ] 1.2 Replace `.config/tools.toml` no-op checks with real test/type-check/format-check commands and include source
      files in existing formatting; verify a deliberate test/type/format failure produces a nonzero result before
      removing it.
- [ ] 1.3 Implement catalog/settings loading at the spec-defined paths; verify valid JSON definitions, missing fields,
      incorrect types, invalid names/settings, unavailable models, and workflow metadata/schema errors with automated
      tests.
- [ ] 1.4 Document the installation paths, fields, defaults, and trusted-code boundary; verify example definitions load,
      unrelated installation data is ignored, and existing operator files are not overwritten.

## 2. Native-configured interactive children

- [ ] 2.1 Implement the bounded local IPC bridge and launch-identity binding; verify separate parents with their own
      children, endpoint/identity binding, malformed or oversized frames, disconnects, and resource cleanup
      automatically.
- [ ] 2.2 Implement owned Herdr pane creation and interactive Pi startup without an initial assignment prompt; verify
      environment/cwd propagation, preserved focus, and returned pane/session identifiers with controlled adapter tests.
- [ ] 2.3 Apply agent tool configuration using Pi's native selection/exclusion facilities and include child protocol
      tools; verify explicit lists, native `-tool` removal, and the empty application-tool list against native selection
      behavior. Do not add a Shepard tool-call guard or custom nested/unknown-tool behavior.
- [ ] 2.4 Consume pi-permission-system's documented interactive-child integration and reported readiness/activity;
      verify successful, delayed, and failed initialization, reload, and shutdown through the consumer boundary without
      duplicating the package's service discovery or permission lifecycle.
- [ ] 2.5 Sequence assignment dispatch after successful session, native configuration, bridge, and permission
      initialization; verify automatically that failed or cancelled initialization never submits the prompt and returns
      known diagnostics without an alternate execution-mode fallback.
- [ ] 2.6 Document the integration boundary and startup diagnostics; verify examples and automated error assertions
      match the dependency's documented consumer API and Shepard's initialization behavior.

## 3. Explicit tools, task lifecycle, and native history

- [ ] 3.1 Implement the eleven separate parent tools and three child tools with the spec-defined inputs and outputs;
      verify tool registration, native argument schemas, errors, catalog/list/inspect results, execution identity
      fields, and complete-output history references through automated contract tests.
- [ ] 3.2 Implement guidance, blocking questions, exact replies, and parent wait/notification handling; verify distinct
      parent sessions route only their own children's messages, stale replies fail, endpoint loss releases waits,
      workflow child questions wake parent waits, and idle/busy parent notifications use native queuing.
- [ ] 3.3 Implement explicit completion and task/session separation; verify idle, settlement, text, exit, and pane
      closure never imply success, completion disconnects before/after outcome recording fail the call without losing
      recorded results, first terminal outcomes survive late submissions, and mixed tool batches cannot replace results.
- [ ] 3.4 Implement interrupt, stop, and owned-pane close using the specified statuses and causes; verify confirmed and
      unconfirmed controls, queued cancellation, question-wait release, workflow descendant cancellation, pane
      ownership, and preserved native history with automated tests.
- [ ] 3.5 Implement the shared per-parent admission queue and separate task/activity/connection fields; verify direct
      and workflow children share the configured cap, blocked/idle assignments retain slots, completed/closed
      assignments release them, and cancelled queue entries never launch.
- [ ] 3.6 Persist and reconstruct the active-branch task index using native custom entries; verify compaction discovery,
      outcome retrieval, recording failures, disconnected child recovery, and lost workflow coordinators without replay.
- [ ] 3.7 Document the tool contracts and recovery limits; verify examples and automated post-task tests cover retained
      sessions, further progress/questions, and immutable original outcomes without reopening workflows.

## 4. Trusted installed workflows

- [ ] 4.1 Load the spec-defined installed workflow modules and validate their exports and schemas; verify named lookup,
      local Draft-07 schema support, invalid input before handler invocation, and rejection of unsupported remote
      references or asynchronous schemas. Use ordinary Node loading, not a sandbox or restricted module loader.
- [ ] 4.2 Implement the specified `ctx.run` and cancellation signal on the shared child runtime; verify single-agent,
      sequential, and parallel workflows, unique step keys, the parent admission limit, and identical native
      configuration for direct and workflow child launches.
- [ ] 4.3 Implement enforced output validation and invocation lifecycle tracking; verify non-JSON/invalid output,
      handler errors, early returns with outstanding children, handled child failures without retries, and workflow
      stop/failure cancellation without closing completed panes.
- [ ] 4.4 Document module/context/outcome contracts and cooperative cancellation with small single-agent and parallel
      examples; verify examples through automated runtime/schema tests without porting existing review workflows.

## 5. Final verification

- [ ] 5.1 Run automated tests, type checking, formatting checks, and package loading from a clean install; record
      results and verify configured project tools execute real checks rather than no-op commands.
- [ ] 5.2 Perform the single operator-assisted smoke pass after implementation: launch one configured interactive child,
      handle one human permission request through pi-permission-system, exchange a message/question and reply, and
      explicitly complete while retaining the child's TUI. Record the observed result once. This is not a recurring
      checklist; do not repeat it automatically after code changes or review feedback, and do not add grouping, load, or
      version-certification exercises. Subsequent verification uses automated tests.
- [ ] 5.3 Reconcile operator documentation with the implemented spec contracts and automated results; verify native tool
      semantics, permission ownership, recovery limitations, and the one-time manual-test boundary are described
      accurately.
