# Design

## Context

See `proposal.md` for scope. This checkout has a Node 22/pnpm development shell and formatting configuration, but no
extension implementation, package manifest, or tests. The current `.config/tools.toml` test/build/lint commands are
`true` and provide no verification evidence.

Pi supplies native tool selection/exclusion, interactive sessions, message queuing, cancellation, and custom session
entries. Herdr supplies pane creation and interactive process hosting. pi-permission-system supplies its documented
interactive-child integration and human permission handling. Use those facilities rather than adding parallel systems.

## Goals / Non-Goals

**Goals:**

- One configured-child launch path for direct calls and workflows.
- Native interactive Pi sessions with permission-package-owned human decisions.
- Small implementation boundaries that support automated tests without a language model.

**Non-Goals:**

- A second tool authorization or permission lifecycle, a workflow sandbox, a durable mailbox, or crash-proof delivery.
- Herdr sidebar/grouping behavior, recurring manual acceptance, load campaigns, or dependency-version certification.
- An alternate execution mode or model fallback hidden behind an integration failure.

## Decisions

### 1. Use a normal Pi package and native configuration

Implement a TypeScript Pi package with a single extension entry point. Select the parent/child role using launcher-owned
environment data and register only the tools for that role. Start sockets and processes from `session_start` or an
operation, not the extension factory; dispose session resources idempotently.

The `configured-execution` spec defines agent/settings paths and fields; the `workflows` spec defines installed module
paths and exports. Use JSON parsing for configuration, normal Node imports for workflows, and ordinary Pi resource
loading for operator-selected context and extensions. Read installed definitions for new launches; retain the resolved
configuration for an existing assignment. Leave unrelated installation data untouched.

Apply the agent's tool selection through Pi's native configuration, then include the three child protocol tools.
Explicit lists and native removal syntax keep their native meaning. This also means inheriting Pi's MCP exposure rules
and unknown-tool behavior rather than implementing a stronger policy in Shepard. Do not add a `tool_call` guard, custom
nested-call rejection, or a second layer for tools registered later. Validate configuration shape; let Pi parse its own
tool-selection expressions and report its own selection errors.

### 2. Initialize the interactive child before submitting its assignment

Pi's native cross-process control uses RPC mode, which replaces the interactive TUI required here. A small local bridge
lets the same interactive child receive structured guidance, question replies, and in-runtime cancellation without
scraping terminal output or creating a second agent session.

Create an unpredictable child-specific socket endpoint in an owner-only temporary directory. Bind it to the assigned
parent/task identity and pass it through the child pane's environment. Use Node local sockets with bounded JSON frames
and validated message kinds. The endpoint is cooperative routing protection, not OS isolation or a delivery service.

Create an owned Herdr pane or tab with explicit cwd and `--no-focus`, using returned identifiers instead of whichever
pane is focused. Configure the environment and start normal interactive Pi with its assigned native session ID, model,
instructions, native tool selection, and required extensions. Do not put the assigned prompt on the command line.

Initialize the child session, its native configuration, the parent bridge, and the permission package's documented child
integration. Supply the assigned identity and wait for successful initialization before calling the child's own
`pi.sendUserMessage()` with the assignment. There is no assigned agent task running before this point, so there is no
Shepard early-tool-call rejection mechanism. Startup failure returns a diagnostic with any known pane/session references
without submitting the assignment.

### 3. Consume the permission package's integration, not its internals

pi-permission-system owns permission service discovery, readiness, request handling, approvals, timeouts, and teardown.
Its integration documentation is authoritative for the consumer wiring; do not restate service lookup, readiness-event
subscriptions, or feature-detection recipes as Shepard features. Shepard supplies launch identity to that integration,
waits for its reported initialization result, and maps reported permission waits into activity.

Permission dialogs and Shepard questions are different interfaces. Shepard communication tools do not resolve permission
requests, and Shepard does not create grants or replicate the package's state machine. Native permission errors remain
integration errors. On reload or shutdown, dispose Shepard's own bridge resources and use the dependency's documented
lifecycle rather than maintaining another permission lifecycle.

### 4. Implement the spec-defined tools directly

The `delegation` spec defines the eleven separate parent tools, three child tools, input/output records, errors, and
role boundaries. Register those tools individually with Pi's native schema validation. Keep their implementations thin:
resolve an owned task, perform the operation, and return the specified record or a failed tool result. No shared
`action` router or policy-override launch fields are needed.

Apply received guidance and cancellation inside the existing child runtime with native message queuing and
`ctx.abort()`. Question calls wait on their exact reply and are released on cancellation or endpoint loss. Parent
questions and terminal outcomes use native `pi.sendMessage()` follow-up queuing with `triggerTurn: true`; progress is
queued for the next turn without forcing one. Native notification is best-effort, not a durable outbox.

After accepting a completion, request native `terminate: true` to avoid unnecessary continuation. Pi only terminates
when all tools in a batch agree, so use the spec's immutable task outcome rather than turn suppression as the completion
boundary. Keep the child's native session available for human follow-up.

### 5. Keep a small task index backed by native history

Use the task identities, statuses, causes, activity, connection fields, and terminal rules defined in `delegation`.
Maintain a parent-owned index keyed by task ID, with workflow-child membership recorded separately from owning
Pi-session identity. This avoids conflating a workflow invocation, its child assignments, and their native session
lifetimes.

Use one in-process admission queue shared by direct and workflow launches. Read the per-parent limit from execution
settings. Idle or blocked unfinished children retain slots; cancelled queue entries never launch. Pane lifetime and task
admission remain independent, as specified.

Use `appendEntry()` for versioned task references, transitions, questions, and outcomes in the parent's native session.
Reconstruct the index from its active session branch and provide a compact delegation reminder on the next model turn.
Acknowledge completion only after recording the outcome. This is not an fsync or exactly-once guarantee; a lost
acknowledgement calls for inspection, not replay.

After reload or restart, retrieve recorded outcomes and session locations without silently restarting work. Live
controls require current connections; missing connections remain uncertain. Coordinator loss follows the workflow
recovery rule in the spec. Preserve native history and surface failures rather than adding a recovery database or replay
service.

### 6. Run trusted workflows with enforced data contracts

Load the ordinary Node modules and execution context defined in `workflows`. Use an explicitly declared JSON Schema
validator dependency for the spec's input/output dialect. Validate arguments before invoking a handler, and validate its
JSON-compatible result before accepting completion. Trusting installed code removes the sandbox requirement, not its
data-contract obligations.

Use normal promises for sequence and parallelism, routed through the same configured-child runtime and admission queue.
Track launched children until terminal even if the handler returns early. Handler failure, invalid output, or stop
cancels unfinished children as specified. Narrower parallelism is ordinary workflow code, not another engine scheduler.

Cancellation is cooperative for installed host code: synchronous loops and module side effects have normal extension
authority and cannot be forcibly preempted in-process. Do not add an implicit retry, model substitution, or review
policy.

### 7. Automate verification

Use the existing Node/pnpm shell, TypeScript checking, and automated tests with controlled Herdr/IPC and permission
integration boundaries. Replace the no-op project-tool commands. Cover catalog/configuration handling, native tool
selection forwarding, initialization-before-dispatch, routing, explicit completion, cancellation, schema validation,
admission, compaction discovery, and disconnected recovery. Test Shepard's integration boundary, not a duplicate of Pi's
or pi-permission-system's behavior.

The operator-assisted smoke pass and its limits are defined in [task 5.2](tasks.md#5-final-verification).

## Risks / Trade-offs

- Trusted workflows and allowed execution tools retain host powers → describe the native trust boundary without claiming
  OS isolation.
- IPC can disconnect or lose notifications → preserve native outcome references and report unknown live state; do not
  invent delivery guarantees.
- Dependency initialization can fail → surface the documented integration error without a fallback execution path.
- Completed native sessions retain resources → provide explicit owned-pane close rather than auto-closing on completion.
- Trusted workflow code can block the event loop → document cooperative cancellation, not a malicious-code kill switch.

## Migration Plan

Install through Pi's normal package mechanism and place definitions at the spec-defined operator paths without replacing
existing files. This is a fresh implementation, not a stored-state migration. Follow the verification tasks in
`tasks.md`.

Dependency changes outside this repository require explicit repository authorization. Rollback disables/uninstalls the
extension and closes only explicitly selected owned panes. Retain native Pi history and leave permission-package-owned
records to that package's lifecycle.
