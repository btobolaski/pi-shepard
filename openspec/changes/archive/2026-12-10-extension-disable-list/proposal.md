# Proposal

## Why

In the operator’s example, `btobolaski/pi-ask-user` should remain available in the interactive Pi session but the
reviewer child should use `shepard_ask` instead. Removing `ask_user` from the agent’s tool selection does not stop that
extension from loading its hooks.

## What Changes

- Add optional `disabledExtensions` to an installed agent definition; for example,
  `"disabledExtensions": ["btobolaski/pi-ask-user"]`. There is no global list or per-call override.
- A nonempty list selects extension entry points from enabled user extensions and built-ins, minus exclusions.
  Project-only factories do not run, and project overrides do not remove user-enabled built-ins. An omitted or empty
  list keeps native discovery, including trusted-project overrides. The parent is unchanged.
- Selection is not an installation policy: Pi may still resolve or install configured packages and discover other
  resources. If Pi reports a user-settings or inventory resolution error, do not launch, even if the unavailable package
  was listed for exclusion. If Pi returns an inventory (including after an offline skip), use it: warn about unmatched
  selectors and continue with the filtered snapshot.
- Always load Shepard’s protocol entry exactly once. If a selector matches it, notify the parent that it is required. Do
  not force-load the permission provider: without exact-session readiness, no assignment is sent.
- Direct and workflow launches share `Herdr.open`. A new launch picks up selection changes; `/reload` does not recompute
  snapshot membership.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `configured-execution`: let an installed agent opt out of loading selected extensions in its child Pi process.

## Impact

This affects agent JSON validation (`src/catalog.ts`), the shared launch arguments and adapter input (`src/herdr.ts`),
the parent diagnostic callback supplied by `Runtime.openNative` (`src/runtime.ts`), existing tests, and the README.
Snapshot mode requires the SDK and the Pi executable used by the selected Herdr host to be the same distribution. The
other host need not be installed or verified; no runtime version handshake is added. Snapshot selection uses Pi’s
resource resolver, native launch flags and the non-public built-in registry at `dist/extensions/index.js`. An unreadable
registry fails the opted-in launch; agents using normal discovery are unaffected. No upstream Pi change, shared settings
edits, or model-facing API changes.
