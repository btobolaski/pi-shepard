# Design

## Context

`Catalog.loadAgent` re-reads agent JSON on lookup. `Herdr.open` builds one Pi argument list for both core `terminal.run`
and TUI `agent start`. Today it explicitly loads Shepard and leaves discovery to Pi. Pi has no single-package exclusion
flag: `--no-extensions` also disables built-ins, but repeatable `-e` entries still load. An extension can execute before
tool selection or the project-trust prompt.

## Goals / Non-Goals

- Keep normal launches unchanged. For opted-in agents, exclude code before Pi runs its factory; continue using the same
  cwd, Pi agent directory, model, instructions and native tools.
- Select entry points, not packages. In the child, `--no-extensions` restricts which extension factories run; it does
  not stop Pi from resolving or installing configured packages or discovering other resources. A package’s skill can
  still be present even when its extension factory never runs. Do not edit shared settings, clone the agent directory,
  or claim sandboxing.

## Decisions

1. **Branch on the validated agent field, not the launch tool.** In `src/catalog.ts`, validate the optional JSON field
   in `loadAgent`: trim strings, reject blank or non-string entries and reject non-arrays. Return a
   `disabledExtensions: string[]` on the validated `AgentDefinition`, defaulting to `[]` only when absent. Do not
   resolve installations while listing the catalog. Omitted and empty arrays use the existing argv unchanged. Any
   nonempty array selects snapshot mode, even if none of its entries match.
2. **Resolve first; match only on success.** In the shared `Herdr.open` path, read the inventory before any native
   launch command. Create the settings manager with
   `SettingsManager.create(cwd, getAgentDir(), { projectTrusted: false })`. Check `drainErrors()` immediately: a
   reported user-settings load error is fatal, not permission to use fallback defaults. Then call
   `DefaultPackageManager.resolve` with an error-on-missing callback for this parent-side lookup. Do not remove excluded
   packages from the resolver inputs. If Pi reports an error, propagate the cause and stop, even if the failing source
   was intended for exclusion. If Pi skips a missing source offline and returns an inventory, accept it as returned: no
   second installation check. Select only enabled user extension records and built-ins, preserving user filters,
   manifests and native order. Resolving with project trust first and filtering afterward would be too late: a project
   entry could already have shadowed a user entry.
3. **Include built-ins deliberately.** `DefaultPackageManager` needs the `builtinExtensions` names as input; its default
   is empty. Retaining enabled built-ins is an operator requirement, not an implicit allowlist. In snapshot mode only,
   resolve `dist/extensions/index.js` relative to the Pi SDK’s public `getPackageDir()` and import its absolute file
   URL, not an unexported package subpath. The inspected Pi 1.3 and 1.8 registries expose `builtInExtensions`; pass
   their names to Pi’s resolver so user `-builtin:…` filters still apply. Keep this non-public layout dependency in the
   snapshot path only; report an unsupported Pi layout if the inventory cannot be obtained, rather than silently
   dropping built-ins.
4. **Match resource identities before composing argv.** Compare against the exact package-source string on package
   records, exact absolute entry path, or `builtin:` ID. To support the operator’s `btobolaski/pi-ask-user` spelling
   across pinned installs, compare `owner/repo` against the full host and repository of GitHub Git sources, ignoring the
   transport, optional `.git` suffix and ref. For shorthand only, a trailing DNS root dot on a recognized GitHub host
   and percent-encoding of unreserved path characters do not change the repository’s identity. Encoded path separators
   are not path boundaries; lookalike hosts do not qualify. Package-source comparisons remain exact regardless of any
   other shorthand selectors in the list. Never match a basename or substring. A package match removes every optional
   extension entry from that source, not its skills or themes. Match against the inventory records and the explicit
   Shepard entry **before** de-duplicating argv. Any match on the mandatory entry, by itself or alongside optional
   matches, is reported as required; only a selector with no matches is reported as unmatched. Exclude the optional
   matches. Emit the explicit protocol entry once, skipping discovered paths to that same file (including symlinks).
   This identifies one Shepard installation, not independent copies of Shepard from different installations; mixing
   those is unsupported. Each nonfatal notice identifies the configured selector and reason without exposing
   credentials. The agent name, zero-based `disabledExtensions` index and reason (unmatched or required) suffice; no
   literal selector text or fixed wording is needed. Send notices through a callback on the `NativeAdapter.open` input,
   supplied by `Runtime.openNative` from its existing `host.diagnostic`. Report before native launch, outside the TUI
   retry loop; neither warning changes the filtered launch.
5. **Pass entry points, not package roots.** Build one argv with `--no-extensions`, the existing Shepard `-e`, and one
   `-e` per remaining unique entry file or built-in. Do not pass package source strings for reinstallation or a
   directory that Pi would expand into additional entries; resolve concrete entry files, or report an unrepresentable
   snapshot. Reuse the argv on TUI busy retries. `PI_PERMISSION_DELEGATION_REQUIRED=1` and the exact-session readiness
   gate remain in place. The permission provider is not a second mandatory entry: do not add it back when excluded. The
   `@gotgenes/pi-permission-system` peer used for Shepard’s own imports does not force-load the provider. If the
   launched child cannot bind and acknowledge exact-session readiness, report the existing failure and do not send the
   prompt.

## Risks / Trade-offs

- **Trust and compatibility:** Explicit `-e` paths can run before a project trust decision. A nonempty list therefore
  ignores project extension sources **and project overrides**, even in a trusted cwd. For example, user-enabled
  `builtin:mcp` stays eligible despite a trusted project’s `-builtin:mcp` when the agent excludes an unrelated
  extension. Omitted/empty lists use native discovery and honor that override. No parent-only CLI extensions are
  implicitly copied.
- **Reload:** The snapshot is the argv, not a file or a copy of extension code. Pi can reload the files at those paths;
  a changed installation, new entry point, or edited exclusion requires a new child launch. Removing a selected file can
  still produce Pi’s normal load error.
- **Pi compatibility:** Check the SDK against the Pi executable used by the **selected host**: core’s `pi` on `PATH`
  **or** Herdr TUI’s `--kind pi`. They must be the same Pi distribution. A core-only or TUI-only installation need not
  install or verify the other host. This is an operator prerequisite, not proof from the parent registry; mixed
  distributions on the active path are unsupported, not automatically detected. This plan does not replace host
  executable selection or add a version handshake. The built-in registry is not a public SDK export. If Pi moves or
  removes it, snapshot launches must report the incompatibility rather than continue with an incomplete list. Ordinary
  launches must not access the registry.

## Migration Plan

Existing agents need no migration. To opt in, add the field to the agent definition and start a new child. To revert,
remove the field or set it to `[]` and relaunch; there is no shared state to restore.
