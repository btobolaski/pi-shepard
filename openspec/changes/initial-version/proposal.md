# Proposal

## Why

The delegation PoC is not a production implementation, and this checkout has no extension source to retain. Build
pi-shepard from scratch as a small, maintainable Pi extension for operator-controlled agents and workflows, using Herdr
and the existing permission-system fork rather than recreating their facilities.

## What Changes

- Launch configured, tool-restricted interactive Pi children in Herdr while the parent continues working. Use each
  child's native Pi TUI for inspection.
- Keep agents prompt-in/response-out. Put parameterized inputs, structured outputs, and caller customization limits in
  operator-installed workflows; support single-agent, parallel, and sequential coordination without imposing a review
  methodology or acceptance policy.
- Execute installed workflows as trusted JavaScript in the host runtime, **without a JavaScript sandbox**. Installing a
  workflow is an operator trust decision, like installing an extension; model-facing calls cannot install code.
- Provide bidirectional guidance, child progress reports and questions, explicit result submission, and basic
  inspect/wait/interrupt/stop controls. Task completion and Pi-session lifetime remain separate.
- Apply per-agent tool selection and exclusions through native Pi configuration, without a second Shepard enforcement
  layer. Integrate pi-permission-system's human-controlled permission handling while retaining the child's interactive
  TUI; permission handling remains separate from delegation communication.
- Use native Pi session history for run references and outcomes, including awareness after parent compaction. Report
  interruptions and failures honestly rather than inferring completion or silently restarting work.
- Deliver installable packaging, real verification commands, and focused automated tests. Replace the current no-op
  test/build/lint configuration during implementation. See [task 5.2](tasks.md#5-final-verification) for the integration
  smoke-test boundary.

This change's specifications supersede `delegation-spec.md`.

Out of scope: porting existing review workflows for feature parity, custom monitoring UI, remote-machine execution,
automatic worktree management, automatic model fallback, an agent-facing administration API, crash-proof message
delivery, and OS sandboxing. Herdr sidebar/workspace grouping, recurring manual acceptance campaigns, load benchmarking,
and dependency-version certification are not Shepard responsibilities. Trusted workflows have host-process authority.

## Capabilities

### New Capabilities

- `configured-execution`: Operator-installed agent definitions, validated launch configuration, and native Pi tool
  selection.
- `delegation`: Interactive Herdr children, human permission routing, communication, explicit completion, and
  supervision.
- `workflows`: Operator-installed trusted JavaScript workflows with constrained caller inputs, outputs, and
  coordination.

### Modified Capabilities

None. The project has no existing main specifications.

## Impact

- New TypeScript Pi package, parent/child integration, tests, package metadata, and installation/operator documentation.
- Herdr, Pi, and the pi-permission-system hard fork are required integration dependencies. Any needed fork changes
  require explicit repository ownership before implementation; this planning change does not edit external repositories.
- Future implementation will configure the existing Node/pnpm development environment and project-tool verification; no
  source, dependency, or build changes are made during this proposal workflow.
- No PoC configuration, workflow ABI, tool surface, or stored-state compatibility is promised. Exact first-release
  contracts are proposed in the design and delta specifications for review.
