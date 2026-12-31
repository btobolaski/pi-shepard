# Tasks

## 1. Forward the parent environment on core

- [x] 1.1 In `src/herdr.ts`, build the core launch overrides as specified in `design.md`. In `test/integration.test.ts`,
      model competing `project/bin/tool` and `system/bin/tool` paths. Set the parent’s `PATH` with the project directory
      first. Assert that `terminal.run` sends the exact expected `env.PATH` string so reversed or missing entries fail.
      Check that an exported `PWD` and a different requested `cwd` pass through unchanged. These tests establish the
      requested search order, not OS lookup or core’s final environment. No live core launch is required. Also check
      compiler flags, a custom value with spaces and `=`, and ordinary Pi configuration. Seed conflicting identity and
      delegation values. Check the exclusions, child binding and marker, unchanged parent environment and unchanged TUI
      commands. Use `testEnv` to restore inputs. Preserve non-environment request checks without comparing or printing
      the full ambient environment.
- [x] 1.2 Extend the direct and queued workflow check in `test/runtime.test.ts` without Nix or direnv markers. Change a
      synthetic export from nonempty to empty while the workflow child waits. Verify each request carries its own
      launch-time value and each assignment still waits for readiness and dispatches once.
- [x] 1.3 Use a synthetic credential in the existing core failure checks. Confirm it reaches the request environment but
      not `hc` or Pi arguments, errors or causes when the native failure echoes the request. Verify task history and
      inspection omit the credential on the runtime path. Run the project tests and type check.
- [x] 1.4 Update `README.md` installation and trust guidance. Verify it replaces the daemon-only advice, distinguishes
      override precedence from core’s native adjustments and covers identity exceptions and the unchanged TUI. Explain
      that core and children receive exported credentials and core persists the overrides in its private terminal state.
