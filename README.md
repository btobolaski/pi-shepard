# pi-shepard

A small [delegation PoC](delegation-spec.md): configured Pi agents run in interactive Herdr tabs, with explicit task
completion, parent/child messaging, and operator-owned workflow contracts. It does not depend on pi-subagents.

**Integration status:** local implementation and automated checks are runnable. Real delegated permissions require the
[permission-fork handoff](handoffs/pi-permission-system.md). Until that integration is installed, children stay
fail-closed with no task or tools enabled. Live sidebar collapsing and the 3-main/21-child resource evaluation have
**not** been verified. No Herdr/Pi source changes are currently proposed; revisit only if the live checklist finds a
concrete gap.

## Setup

Requirements: Node.js 22.19+, pnpm, Pi 0.85.1 (the tested API/type version), a running Herdr workspace, and the modified
pi-permission-system fork in `btobolaski/pi-packages` (`packages/pi-permission-system`). The development shell also
provides treefmt and its formatters.

```sh
pnpm install --ignore-scripts
cp shepard.example.json shepard.json
```

Edit the ignored `shepard.json`:

- Set `permissionExtension` to the updated fork's `packages/pi-permission-system/src/index.ts`. The installed checkout
  is `/home/brendan/.pi/agent/git/github.com/btobolaski/pi-packages/`. Shepard loads that extension and imports the
  adjacent public `service.ts` API for exact-session delegation readiness and wait observation. Restart the parent and
  children after upgrading; both must use the same Pi agent directory and support `interactive-delegation-v1`.
- Replace `provider/model-id` with an exact authenticated Pi `provider/model` identifier. No automatic model fallback is
  implemented. Provider-qualified model IDs may contain additional slashes, e.g. an OpenRouter model.
- Choose each agent's instructions and exact tool-name allowlist. `shepard_contact` and `shepard_complete` are always
  added as protocol tools; all other tools must be listed. Pi's native `--tools` registry restriction excludes unlisted
  built-in and extension tools, including tools registered later. This is separate from permission handling.
- Add any required tool/provider extensions explicitly in the agent's `extensions` list. Ambient extension, skill,
  prompt-template and context-file discovery is disabled in children. Include supporting context in the instructions or
  task. An unavailable configured tool prevents startup. Extension paths are relative to this config file unless
  absolute. If needed, explicitly include Herdr's installed `herdr-agent-state.ts` for richer sidebar status reporting.

Run the parent **inside Herdr**, keeping the existing permission-system extension loaded:

```sh
pi -e ./src/index.ts --shepard-config ./shepard.json
```

Keep the parent's Herdr reporting extensions loaded too. With the installed Herdr integration (version 9), native
permission dialogs need both `herdr-agent-state.ts` and the existing `herdr-ui-prompts.js` adapter. An isolated parent
started with `--no-extensions` must load both explicitly; otherwise the child can show blocked while the parent hosting
its dialog does not. Shepard does not replace this native-dialog reporting path.

The flag explicitly selects operator-owned configuration. Without it, Shepard loads `shepard.json` only in a trusted
project. Runtime records are stored under `$PI_CODING_AGENT_DIR/shepard/<parent-session>/<run-id>/`, defaulting to
`~/.pi/agent/shepard/`. They can contain task text, file contents and results; treat them as sensitive. Permission
transport and audit records belong to pi-permission-system, not these mailboxes. Nothing installs global extensions or
edits another repository automatically.

## Agent and workflow contracts

Agents take a prompt and return a string through `shepard_complete({result: "..."})`. Their configured instructions,
model and tools apply whether called directly or through a workflow.

A workflow wraps one agent with fixed instructions plus input/output JSON Schemas (Ajv strict draft-07 validation).
Input schemas must be objects with `additionalProperties: false`; nested schemas retain the constraints you declare.
Schemas use standard JSON Schema keywords, without custom formats or externally loaded references. Invalid schemas fail
configuration loading. Values are validated without coercion/default insertion/property removal by Shepard. Inputs,
messages and persisted records are bounded to 128 KiB; prompt/message strings are limited to 32,000 characters.

Each configured workflow becomes its own tool. Callers cannot supply another model, agent, instructions, extensions or
output schema through that tool. For example, the sample workflow exposes:

```text
shepard_workflow_inspect_readme({"path":"README.md"})
```

Only valid `shepard_complete` results finish the task. Becoming idle, exiting, and closing a pane never count.
Completion is single-assignment; later messages use `shepard_contact`. Completion leaves the Pi TUI open for normal
operator interaction. Additional enforcement against follow-up messages circumventing workflow intent is outside this
PoC.

## Tools and human controls

| Surface                                     | Purpose                                                                                                                  |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `shepard_delegate({agent, task})`           | Launch a configured child; returns after startup, while its task continues.                                              |
| `shepard_workflow_<name>(input)`            | Launch a child using the workflow's fixed contract.                                                                      |
| `shepard_status({id?})`                     | Retrieve task result, separate activity state, placement and record directory. Lists at most 50 runs when ID is omitted. |
| `shepard_message({id, message, question?})` | Queue guidance, or answer a specific blocking child question ID. No permission decisions.                                |
| Child `shepard_contact({kind, message})`    | Send `progress`, or ask a blocking `question` with a ten-minute reply deadline.                                          |
| Child `shepard_complete({result})`          | Validate and persist the explicit task result. Ends the current turn, not the session.                                   |

Question notifications label both IDs and include a complete `shepard_message` reply call. Replace only its `message`:
`id` is the run ID, and `question` is the entire question ID, including its numeric prefix. Omit `question` for
guidance.

Messages and completions wake an idle parent and queue as follow-ups while it works. Started children also send an
attention notice if they settle idle, error, or shut down without completing. The task remains incomplete: inspect or
guide the child, or report the problem, rather than polling indefinitely. End the parent turn to wait for events;
`shepard_status` is for on-demand inspection, not a polling loop. Heartbeats do not repeat these notices, and silence
from a working child is not treated as failure. A killed process cannot send a shutdown notice; its activity eventually
becomes `unknown`.

Permission requests automatically use pi-permission-system's existing parent-side dialogs, choices, grant scopes and
configured timeout. Shepard has no permission command, approval tool, or permission request/response mailbox. Sending
“approve” through ordinary messaging has no permission effect. Children launch with
`PI_PERMISSION_DELEGATION_REQUIRED=1` and remain inactive until their exact-session `connectDelegation` handshake
succeeds. Wait subscriptions update Shepard's activity and emit balanced `herdr:blocked` events to the explicitly loaded
`herdr-agent-state.ts` adapter. Neither wait observations nor readiness acknowledgements decide permissions. The child's
TUI remains available during a wait. Task and guidance delivery apply the agent instructions through Pi's prompt path,
with slash-command and prompt-template expansion disabled.

Children are tabs in the parent's explicitly identified `HERDR_WORKSPACE_ID`; launches never use whichever pane happens
to have UI focus and never focus the child. Workspace-level collapsing is intentionally delegated to Herdr, not a new
parent/child tree UI.

## Persistence and limits

- Parent compaction/reload does not erase run directories. Parent session entries track delivered message IDs; resuming
  the same session restores delivery tracking. A different parent session does not adopt another parent's children.
- Status listing returns the last 50 IDs in lexicographic run-ID order, not creation-time order. Supply a run ID to
  retrieve a run omitted by that cap.
- Startup is at-most-once. An interrupted kickoff requires explicit guidance/operator recovery, not blind retries.
  Failed or ambiguous launches preserve their pane and placement/error records for inspection.
- Child `/reload` can reconnect to the same assignment; switching/forking the child to a different session is disabled
  to avoid changing its identity. Continue chatting in the existing session after completion normally.
- The heartbeat is activity only. After 15 seconds without updates, activity becomes `unknown`. No inactivity watchdog
  infers task completion or kills a quiet child.
- Mailboxes and delivery history are retained, not automatically garbage-collected. Polling scans record names every 500
  ms but skips delivered messages before reading them. Directory scans still grow with history; evaluate their cost with
  the target workload. Remove old directories manually only after their sessions stop.
- No automatic retries, workflow DAG engine, remote placement, worktree management, scheduler or custom monitoring UI.
  Parallelism is simply multiple launches. Avoid assigning overlapping writes to concurrent children in this shared cwd.
- This is **not a sandbox**. Only configured tools are available, but explicitly loaded extensions are trusted code.
  Agents with sufficient filesystem/shell powers can access same-user state and Herdr's socket. The spec accepts that
  bypass temporarily; normal message and permission interfaces do not grant agents approval authority.

## Verification

```sh
pnpm test          # Node test runner; no provider calls or real panes
pnpm build         # TypeScript typecheck; Pi loads the .ts entrypoint directly
treefmt            # Uses .prettierrc.json for Markdown/JSON/YAML/TypeScript
```

The configured project-tools test/build/formatter commands run these same checks; lint also runs `pnpm build`. Tests
cover schema constraints, fail-closed delegation startup, readiness replacement/shutdown, wait reporting, explicit
completion, post-completion interaction, question replies, removal of the permission UI/transport, parent
attention/reload delivery, real-SDK prompt/tool-registry restrictions (without provider calls), and a fake Herdr
Unix-socket launch. These do **not** substitute for live Pi/Herdr/fork integration or resource measurements.

### Live PoC checklist

Run after the permission-fork handoff is installed. Record Pi, Herdr client/server and fork revisions, machine details,
observations and any failed step. A mocked permission service is not proof of successful live integration.

1. Start a parent inside Herdr with the configured fork and launch the sample reader. Confirm the parent remains usable,
   the child opens unfocused in the same workspace, and its native Pi TUI is inspectable.
2. Inspect the child's model and tool list. Unconfigured tools must be absent, not merely permission-denied. Confirm the
   agent instructions appear in its system prompt. Missing models/tools/delegation support must fail closed.
3. Ask the child to send progress and a question. Verify the parent receives them, replies using the exact question ID,
   and can send further guidance. Confirm no slash command is executed from a message's text.
4. Trigger a tool request whose PreToolUse hook outcome is ask/defer and has no prior human session grant. Keep the
   child TUI open. The parent's normal permission dialog must open automatically, without a Shepard command. Deny once,
   then separately allow another request and exercise applicable session-scope choices. Check actual execution and grant
   scope. Confirm Shepard and Herdr both show blocked during the wait and clear afterward. Ordinary parent replies
   cannot decide it; cancellation and parent absence must fail closed.
5. Run `shepard_workflow_inspect_readme`. Reject an extra input key and an invalid output; accept a valid output only
   through `shepard_complete`. Leave another child idle/closed without completing and verify its task stays incomplete.
6. After completion, chat directly with the child. Ask it to send another progress message. Verify the parent receives
   it while the original task result remains unchanged.
7. **Demonstrate grouping:** launch several children, collapse the containing workspace in Herdr's sidebar, and verify
   their rows hide together while unrelated workspaces remain visible. Expand it and inspect the same child again.
   Capture an observation/screenshot; source claims alone do not satisfy this requirement.
8. **Evaluate resources:** use three main Pi sessions with seven children each (24 Pi sessions total). Use read-only
   work to avoid shared-cwd conflicts. Observe process count, RSS/CPU and typing/message latency while active and idle;
   record measurements and subjective responsiveness. No numeric pass threshold was agreed. Collapse each workspace
   during this run too. Ask the operator whether the observed cost is acceptable.
9. Reload/compact the parent and verify statuses/results are retrievable without duplicate delivery. Exit/close only
   panes created for this exercise after inspecting results; closing is cleanup, never a completion signal.
