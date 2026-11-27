# Tasks

## 1. Allocate and exercise length-safe endpoints

- [x] 1.1 In `test/bridge.test.ts`, use a valid long `TMPDIR` with a multibyte prefix that fits by character count but
      exceeds the socket byte budget before the random suffix. Keep two real Shepard listeners open, connect to each
      advertised address, and verify distinct messages reach only their assigned handlers. Confirm the regression fails
      before the fix; restore the environment and clean up both listeners and the fixture even on failure.
- [x] 1.2 In `src/bridge.ts`, choose the root using the full socket pathname’s byte budget before creating the private
      directory. Verify that the regression passes with the long `TMPDIR` unchanged, a candidate exactly at the 103-byte
      budget still binds under its original temporary directory, and disposal removes the allocated directories in both
      cases.

- [x] 1.3 Document the 103-byte pathname budget and per-socket `/tmp` fallback in `README.md`. Verify against `listen()`
      that `TMPDIR` remains unchanged and that the documented permissions, visibility, and startup failure behavior
      match the implementation.

## 2. Verify child launch

- [x] 2.1 Run `pnpm test`, `pnpm run check`, `pnpm run lint`, and `openspec validate handle-long-tmpdir --strict`.
      Repeat acceptance with the Pi parent’s long `TMPDIR` unchanged: admit two children concurrently and confirm each
      reports its own distinct message to the parent under the correct task ID.

## Workflow follow-up

- Run the required OpenSpec implementation review before reporting the fix complete.
