# Design

## Context

`src/bridge.ts` owns both ends of a pathname-based Unix socket. `listen()` returns the address and a disposer; the
runtime passes that address to the child before the handshake. See `proposal.md` for the failure observed in acceptance
testing.

## Goals / Non-Goals

Keep the existing socket transport, per-child directory permissions, and cleanup ownership. Do not change the process
environment, other temporary files, or how either Herdr host launches a child.

## Decisions

Select the socket directory root **before** allocating it. Keep `os.tmpdir()` when the UTF-8 byte length of the complete
candidate pathname fits a conservative Unix socket budget (at most 103 pathname bytes, leaving room for the terminator
on macOS and Linux). Include separators, `shp-`, the six bytes added by `mkdtemp`, and `/child.sock` in that
calculation. Otherwise use the short absolute root `/tmp` for this allocation only. Use the same `mkdtemp` and disposal
path in either case; no shared Shepard directory or predictable socket directly under `/tmp`.

Do not rely on retrying a failed bind: in the reported environment the first listener bound a truncated address without
reporting an error. Other runtimes may reject an overlong pathname instead. Shortening only the socket filename also
leaves the unbounded prefix intact.

## Risks / Trade-offs

- A valid filesystem path can exceed the socket budget in bytes even if it looks short in characters. Test with a
  multibyte `TMPDIR` and real connections.
- The fallback requires a writable `/tmp` shared by the parent and child. If private directory allocation there fails,
  propagate the existing startup error rather than weakening permissions or silently switching transports.

## Migration Plan

No stored-data migration is needed. Root selection applies only to new listeners; it does not move existing endpoints.
Rolling back restores the original allocation behavior for future launches.
