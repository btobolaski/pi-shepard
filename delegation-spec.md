# Delegation specification

## Status

This is a basic record of the discussion so far, not a complete or approved implementation specification.

Superseded by the [approved initial-version specifications](openspec/changes/initial-version/specs/).

## Agents and workflows

The operator explicitly clarified the following distinction:

- **Agents are prompt in, response out.**
- **Workflows add structure and constraints around agents.** Their inputs can be parameterized and constrained, and
  their outputs can also be structured and constrained.
- **Per-agent tool restrictions must be retained.** It must be possible to constrain which tools a specific agent can
  call.

The resulting working model separates interface contracts from coordination:

- An agent runs with configured instructions, a model, and enforced tool permissions. Tool restrictions apply outside
  workflows as well as within them.
- A workflow provides an operator-defined contract. The caller controls only what that contract exposes.
- Individual execution, parallelism, sequencing, and dependencies are coordination capabilities, not what defines a
  workflow. A workflow can wrap a single agent.

## Herdr-backed proof of concept

### Goal and scope

Demonstrate delegation using Herdr to host interactive Pi subagents, with Pi's own TUI providing conversation inspection
instead of building a comprehensive monitoring UI. Evaluate Herdr, Pi, the delegation extension, and the existing
pi-permission-system hard fork as one system rather than requiring each component to work unchanged in isolation.

The PoC covers the requirements below; it does not require implementing the entire broader capability list.

### Child launch and inspection

- Launch configured Pi subagents in Herdr panes while the parent can continue working.
- Apply each agent's instructions, model, and permitted tools. Retain enforced per-agent tool restrictions rather than
  launching unrestricted main-agent sessions.
- Use the child's native Pi TUI for operator inspection and interaction.

### Sidebar grouping

- Allow subagents to be collapsed in Herdr's sidebar so concurrent work does not require a flat list of every agent.
- Workspace-level collapsing is sufficient. Multiple main agents in the same workspace may be grouped and collapsed
  together; a dedicated parent/child agent hierarchy is not required.
- Verify this behavior in the PoC. Existing workspace collapsing was reported during research but has not been
  demonstrated in this project.

### Permission delegation

- Integrate child permission handling with the existing pi-permission-system hard fork. Modifying that fork is expected
  integration work, not a feasibility blocker.
- A child must be able to retain its interactive TUI while participating in permission delegation.
- Normal delegation and communication paths must not give an agent authority to approve another agent's permission
  request. Permission decisions remain human-controlled.
- The operator accepts a known bypass as an interim risk and motivation to introduce sandboxing sooner. Closing that
  bypass or establishing complete isolation is not a prerequisite for this PoC.

### Communication and completion

- Support child-to-parent progress updates and questions, and parent-to-child replies and guidance.
- Use an explicit completion tool call to signal completion of the assigned task and deliver its result to the parent.
  Session idleness, process exit, and pane closure are not substitutes for that signal.
- Completion does not require closing the Pi session. The operator may continue interacting with it afterward without
  special handling.
- If subsequent interaction causes the child to send further messages to the parent, the parent decides what to do with
  them.

### Accepted limits and evaluation

- Workflow inputs and outputs retain their declared constraints. Additional enforcement against follow-up messages
  circumventing workflow constraints is not required.
- Resource use is evaluated with a runnable PoC, not as a prerequisite to building one. The discussed workload is three
  main agents with seven subagents each; no numeric resource or responsiveness thresholds have been agreed.
- Keep the implementation small and focused. pi-subagents may provide inspiration for integration points, but it is not
  an architectural template or a feature-parity target.

## Broader capabilities discussed

The following is the high-level working list proposed in the conversation. Except where covered by the PoC requirements
above, these capabilities have not each been individually confirmed as requirements.

### Operator-owned agents

Define agent instructions, models, permitted tools, and supporting context. Reuse existing Pi and Claude Code
definitions where practical, without requiring adoption of packaged personas.

### Background execution and coordination

Run individual tasks, parallel workers, and multistage workflows with dependencies. The parent can continue independent
work or wait when it needs a result.

### Operator-owned workflows

Define reusable review and development processes with controlled inputs and outputs. The operator determines what
callers may customize. The execution engine does not impose its own development methodology or acceptance policy.

### Context and workspace control

Control what information a child receives and where it works, avoiding accidental context overload or conflicting edits.
This capability was proposed by the assistant, not confirmed by the operator.

### Communication and follow-up

Children can report progress and ask questions. Parents can answer, redirect work, and follow up on results. The PoC
section above records the agreed communication and post-completion behavior.

### Human and parent supervision

Provide persistent activity indicators and readable, complete conversation inspection for the operator. Give the parent
concise status, requests needing attention, and results without requiring it to ingest entire transcripts.

### Control and recovery

Stop work, understand failures, and recover or retry when appropriate. Preserve operator-controlled model fallback.
Distinguish an agent needing help from one quietly doing legitimate work.

### Results and history

Retrieve outcomes, outputs, diagnostics, and prior exchanges reliably. Parent compaction should not erase awareness of
running work or how to retrieve its results.

### Small, stable operating surface

Keep routine instruction overhead low. Working agent definitions and workflows should not need constant repair after
upgrades.
