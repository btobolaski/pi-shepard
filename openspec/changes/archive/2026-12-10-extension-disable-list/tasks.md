# Tasks

## 1. Agent configuration

- [x] 1.1 Parse the optional JSON field in `Catalog.loadAgent`; store the normalized list on `AgentDefinition` in
      `src/catalog.ts`. Extend the existing validation table in `test/catalog.test.ts` for
      null/non-array/non-string/blank failures with path and field diagnostics. Verify missing/empty arrays yield `[]`
      and valid selectors are trimmed. Reuse the existing named-lookup test; no new caching test.
- [x] 1.2 Document the operator’s example in `README.md`: `"disabledExtensions": ["btobolaski/pi-ask-user"]`. Validate
      the excerpt with a temporary copy of the reviewer definition; leave `examples/agents/reviewer.json` unchanged.

## 2. Filter and launch

- [x] 2.1 Resolve the inventory of enabled user extensions and built-ins for nonempty lists at `Herdr.open`. In one
      temporary user/trusted-project fixture, enable `builtin:mcp` in user settings, disable it in the project and
      exclude an unrelated user extension. Check for `-e builtin:mcp` in the snapshot argv. For omitted and empty lists,
      assert Shepard sends the unchanged native argv (no snapshot flags): Pi owns discovery and honors the
      trusted-project override. Check that project-only entries, user-disabled entries and filtered package siblings do
      not enter the snapshot. Ordinary discovery must not read the snapshot registry.
- [x] 2.2 Give `Herdr` an inventory reader defaulting to Pi. Check matching with one table of constructed records,
      without repeating filesystem setup: exact source, absolute entry path, built-in ID, pinned GitHub `owner/repo`
      (SSH/HTTPS, `.git`, ref), lookalike rejection, multi-entry package and duplicate selector. Supply
      `host.diagnostic` from `Runtime.openNative` through the adapter input; update affected call sites and fakes. At
      the launch boundary, verify a partial or complete miss reaches the parent as a nonfatal diagnostic and uses the
      filtered argv. A match on the explicit Shepard entry must retain it once, report **required**, not **unmatched**,
      and still exclude any optional siblings the selector matches. Check both an explicit-only Shepard entry and a
      symlink-discovered copy of the same entry.
- [x] 2.3 Verify the resolution boundary before selector matching: make the reader report a resolution error for the
      configured package named for exclusion and, separately, simulate an unreadable SDK registry. In the disposable
      settings fixture, use malformed user settings to verify Pi’s recorded settings-load error is surfaced, not
      replaced by defaults. Assert each failure reports its cause without native launch. When Pi instead returns an
      inventory after an offline skip, verify Shepard uses it, warns about the absent match and launches; do not probe
      the missing installation or modify installed dependencies.
- [x] 2.4 Keep automated core and TUI argv coverage: `--no-extensions` and separate `-e` entries for snapshots,
      unchanged argv for omitted/empty lists, unchanged selection on a TUI busy retry. Check the excluded permission
      provider is not re-added and the existing exact-session gate withholds the assignment when readiness is
      unavailable. Direct and workflow launches must retain native tool selection.
- [x] 2.5 Run one manual startup smoke check on the available Herdr host, using disposable settings and a trusted
      project. Verify the SDK and **that host’s** Pi executable use the same distribution; record the host and
      distribution. Give a retained user extension, an excluded one and a project-only extension distinct factory
      markers. Launch in snapshot mode and record that only the retained marker fired. Do not install or verify the
      other host or add a runtime version handshake. Passed on `2be053be` in disposable Herdr core `smk-bann9mot`:
      parent and child used the same Pi 1.8.0 distribution. All three factories ran in the parent. In the child launched
      by `Herdr.open`, only `retained-user` ran; `excluded-user` and `project-only` did not. No assignment was
      dispatched.
- [x] 2.6 In the README, document the four selector forms (exact package source, absolute entry path, `builtin:<name>`,
      GitHub `owner/repo`). Use the `builtin:mcp` example to contrast snapshots with native trusted-project overrides.
      Check the notes distinguish entry-point selection from package installation and other discovery, errors from
      successful offline skips, and required matches from unmatched warnings. Include the unchanged permission gate,
      active-host prerequisite, reload limit and return to native discovery. Run `pnpm test`, `pnpm run check`,
      `pnpm run lint`, and `openspec validate extension-disable-list --strict`.
