# Proposal

## Why

A Herdr core child starts in the parent’s working directory but gets its tools from core’s environment. In this project,
a child could not find `treefmt` or `bun` and resolved `node` and `pnpm` outside the parent’s Nix dev shell.

## What Changes

- **BREAKING**: At each local core launch, Shepard supplies the parent Pi process’s current exports as `terminal.run`
  environment overrides for direct and workflow children. Ordinary exports, including empty strings, take precedence
  over core defaults. Core can retain other defaults and makes its own native adjustments.
- Keep Herdr terminal and Pi session identity separate. Each child still gets its own Shepard binding and required
  permission delegation. Do not expose inherited values in launch arguments, task records or launch diagnostics.
- Leave Herdr TUI launches unchanged. Do not run Nix, direnv or a shell to reconstruct the environment.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `configured-execution`: Define environment inheritance, identity exceptions and the trust boundary for core launches.

## Impact

The change affects the core launch in `src/herdr.ts`, existing checks in `test/integration.test.ts` and
`test/runtime.test.ts`, and the core setup and trust guidance in `README.md`. Operators must trust core and child
processes with the parent’s exports. Core persists the overrides, including exported credentials, in its private
terminal state. No new dependencies, settings or tool parameters are needed.
