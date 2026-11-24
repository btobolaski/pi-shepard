# Design

## Context

`src/herdr.ts` captures TUI identity and owns both native commands (create a tab, then start Pi in its root pane).
`src/runtime.ts` calls the same adapter for admitted direct and workflow children. Its ownership callback records the
pane before dispatch; explicit close can later use a live or replayed reference. A core terminal address is not a pane
ID.

## Goals / Non-Goals

Use Herdr's native parent link rather than implementing a sidebar tree. Support local core terminals whether or not a
Desktop window is open. Remote machines, a new host setting, automatic tab promotion, and changes to the Pi
permission/assignment protocol are out of scope.

## Decisions

1. **Choose from the parent environment.** At the existing parent-identity capture point prefer a nonempty
   `HC_TERMINAL_ID`; otherwise use TUI validation unchanged. Check at child admission before bridge allocation, not at
   extension load (listing agents needs neither host). No binary probes, focus lookups or cross-host retry. Even with
   both identities a broken core must not open a tab elsewhere.
2. **Share Pi setup, branch only for the native operation.** Prepare the same private instruction file, interactive Pi
   argument vector, cwd and binding. TUI retains its exact commands and busy retry. For core, use the background
   equivalent of `hc run --bg --parent <parent> --no-notify`: one local `terminal.run` request through `hc connect`,
   with explicit parent and no wait. The intended Pi executable must receive its startup flags as process arguments even
   when the operator has a template named `pi`. In the hc 0.1.20 probe, bare `pi` selected the template; an absolute
   executable path started Pi 1.6.0 with the flags as process arguments. Keep the assignment out of argv and template
   messages; dispatch it only through the ready bridge. Send `SHEPARD_BINDING` and `PI_PERMISSION_DELEGATION_REQUIRED=1`
   in the request's `env`, not in displayed argv or a shell command. The CLI run flags do not include a child-env
   option, and core's daemon does not inherit the caller's arbitrary environment. Use a task identity label for
   ownership, **not** Desktop placement labels. Do not invoke `herdr-app`, request keep, or auto-remove. Core owns
   terminal lifetime and grouping; Shepard's bridge remains the only assignment channel.
3. **Claim the right handle.** Validate the native result (including the returned nonempty local child address, matching
   parent and ownership label); never treat the parent as the child. Record a known owned terminal even if launch
   subsequently fails. A finished terminal or an unresolved spawn is not a successful Pi start. Bound the single core
   request to 35 seconds, do not retry, and preserve the existing readiness wait after successful launch. On an
   ambiguous response report uncertainty; do not discover a substitute by name.
4. **Keep resource identity through replay.** Use one optional
   `resource: { kind: "pane" | "terminal", id: string, open: boolean }` in child runtime state, task detail and history.
   Omit it before acquisition; after confirmed close keep its kind and ID with `open: false`. Workflows do not own a
   resource. Neither host exposes pane aliases. Records containing `paneId` or `paneOpen` fail normal Shepard
   validation, even when `resource` is absent. Route close by the stored kind, not by parsing an ID or re-detecting the
   UI. Coalesce concurrent closes only for the same owning task and resource. Two tasks with the same recorded kind and
   address on different cores must not share the operation or its confirmation. This needs no persisted core registry or
   history migration. Use core's native get/kill addressed to the specific terminal, verifying the task identity label
   on the selected core before killing (addresses are unique only on one core). Treat a verified finished terminal as
   closed; report missing, mismatched or unconfirmed results without asserting closure. Never remove history or
   substitute an active terminal. Stop/interrupt still use the existing Pi path, not kill.

## Risks / Trade-offs

- A core child can connect before its launch reply, or a reply can arrive after close/retirement. Preserve the runtime's
  existing handoff/join and readiness sequencing. Never dispatch on a stale acknowledgement or close a guessed resource.
- Repository tests verify Shepard sends the actual parent, issues no Desktop placement or focus command, waits for
  readiness before assignment, and targets the owned child on close. They do not observe how Desktop renders its
  sidebar. Desktop's [0.1.16 guide](https://github.com/herdrdev/herdr-app/blob/v0.1.16/defaults/AGENTS.md) describes the
  default sidebar behavior; custom layouts may present children differently.

## Migration Plan

Shepard is unpublished and has no user or development histories to preserve. No dual reader, migration or downgrade
support is required.
