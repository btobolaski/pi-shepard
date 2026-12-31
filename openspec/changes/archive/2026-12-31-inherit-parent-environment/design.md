# Design

## Context

`Herdr.open` in `src/herdr.ts` already selects the core Pi executable from the parent’s `PATH`. It sends the child’s
working directory, binding and permission marker to `terminal.run`, but not that `PATH`. This explains the different
tool versions in `proposal.md`.

Core merges the request’s `env` overrides into its own environment, then applies native adjustments. For example,
[Herdr core 0.1.23 sets `PWD` from the requested working directory](https://github.com/herdrdev/herdr-core/blob/v0.1.23/crates/herdr-core/src/api/run.rs#L220-L221)
after the merge.

## Goals / Non-Goals

**Goals:** Use the same source of exports for both kinds of core child, before Pi loads extensions. Keep the overrides
out of Shepard’s stored task state.

**Non-Goals:** Do not reconstruct unexported shell state, synchronize later changes, clear core’s environment, change
host selection or introduce an environment configuration API.

## Decisions

1. **Use the existing core request.** For core only, populate the `env` field of `terminal.run` from the parent’s
   `process.env` at launch, not when work enters the queue. Copy strings unchanged, including empty values and the exact
   order of `PATH` entries. Forward an exported `PWD` like any other value and pass `cwd` separately. Do not change the
   parent or compensate for core’s native adjustments. A list of build variables would miss project exports; running
   `nix develop` or `direnv exec` could select a different environment and repeat shell hooks.
2. **Exclude identity, not configuration.** Omit the following parent values from the override map. A blind copy could
   make the child address the parent terminal or reuse a session. Dropping all `PI_*` variables would also discard
   configuration such as `PI_CODING_AGENT_DIR` and `PI_PACKAGE_DIR`.
   - Core terminal and TUI context: `HC_TERMINAL_ID`, `HC_TERMINAL_SOCKET`, `HC_SCOPE`, `HERDR_ENV`, `HERDR_PANE_ID`,
     `HERDR_TAB_ID`, `HERDR_WORKSPACE_ID`, `HERDR_SOCKET_PATH`, `HERDR_STARTUP_CWD`.
   - Terminal identity and resume: `TERM`, `COLORTERM`, `TERM_PROGRAM`, `TERM_PROGRAM_VERSION`, `XTVERSION`,
     `OSC7577_TOKEN`. Let core supply its own defaults.
   - Pi runtime metadata: `PI_SESSION_ID`, `PI_SESSION_FILE`, `PI_PROVIDER`, `PI_MODEL`, `PI_REASONING_LEVEL`,
     `PI_SUBAGENT_PARENT_SESSION`, `PI_SCRATCHPAD_DIR`.

   Apply the existing child binding and required permission marker last. Keep the explicit parent reference, task label,
   Pi arguments and readiness checks. Do not filter the environment of `hc connect` itself: it must reach the selected
   core. Keep the TUI’s two explicit overrides separate from the core map.

3. **Send the map only in the RPC body on stdin.** Command arguments are visible to other tools. Keep the existing error
   categories instead of including native output or exceptions that can echo the request. Do not put the map in the
   binding, instruction snapshot, task record or diagnostic.

## Risks / Trade-offs

- **Credential exposure** → Core, children, extensions and their tools can read exported secrets. The operator accepts
  that
  [core persists the request overrides](https://github.com/herdrdev/herdr-core/blob/v0.1.23/crates/herdr-core/src/api/run.rs#L164-L174),
  including exported credentials, in its private terminal state. This is separate from Shepard’s task history and
  diagnostics.
- **Core-only values can remain** → Describe inheritance as overrides, not an exact clone. A missing variable is not an
  instruction to unset a core default. An explicitly empty string is an override.
- **Large environments can exceed native limits** → Report the existing launch failure without retrying with a partial
  environment or printing the request.

## Migration Plan

Replace the daemon-only setup advice before rollout. Review parent exports for credentials and conflicting tool paths.
The change applies to new launches only. Revert to the previous launcher to restore daemon-based defaults for future
children; no settings or history migration is needed.
