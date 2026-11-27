# Proposal

## Why

Shepard builds each child socket address under the parent’s temporary directory. In acceptance testing, a long `TMPDIR`
caused distinct addresses to truncate to the same Unix socket name, so the second listener could not bind, before Herdr
even launched that child.

## What Changes

- Make concurrent children reachable through distinct private bridge endpoints even when the parent’s `TMPDIR` is too
  long for a Unix socket pathname. No environment change or user configuration should be necessary.
- Verify independent communication with two live listeners, not just distinct pathname strings.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `delegation`: Child bridge reachability and isolation must not depend on the length of the parent’s temporary
  directory path.

## Impact

The change belongs in `src/bridge.ts` and its existing tests in `test/bridge.test.ts`. Direct and workflow children use
the same allocator. No change to the Herdr launchers, RPC protocol, public tools, or dependencies.
