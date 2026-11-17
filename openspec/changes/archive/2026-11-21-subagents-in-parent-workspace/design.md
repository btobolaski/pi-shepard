# Design

## Context

See [proposal.md](proposal.md#why) for the reported failure and the [delegation delta](specs/delegation/spec.md) for the
behavior contract. This design records the native targeting choice and the operator-selected missing-identity policy.

`src/index.ts` constructs a `Herdr` adapter for each parent session. The adapter captures the parent workspace ID and
passes it to `tab create`. Before task 3.1, `Runtime.launch()` allocated the bridge listener before `Herdr.open()`
checked the parent identity. For both direct and workflow children, a listener failure could therefore mask a missing
workspace ID. The runtime now calls `checkParent()` before allocating the listener.

During planning, `herdr --version` reported `herdr 0.9.5`, and `herdr tab create --help` listed
`--workspace <WORKSPACE_ID>` alongside `--cwd <PATH>`, repeatable `--env <KEY=VALUE>`, and `--no-focus`. Reading the
current parent process environment with `printf` produced `HERDR_ENV=1`, `HERDR_PANE_ID=w9:p1`, and
`HERDR_WORKSPACE_ID=w9`, confirming that this managed parent supplies the workspace identity.

A local, gitignored protocol-22 schema capture (`.direnv/herdr-live-api-schema.json`, `TabCreateParams`) also lists
optional `workspace_id` and `focus: false`; it is not a tracked artifact. Reproduce that API inspection with
`herdr api schema --json`. These are local interface observations, not live verification of off-screen tab creation or
focus preservation.

The existing delegation requirement excludes workspace grouping, and the archived `fix-session-creation` design
explicitly used Herdr's default workspace. This change supersedes that destination decision only: select the parent's
existing workspace, without introducing broader grouping policy.

## Goals / Non-Goals

**Goals:**

- Fix destination selection once at the shared native adapter seam, using Herdr's existing routing option.
- Keep workspace identity local to each parent adapter and independent of UI focus or queued admission timing.

**Non-Goals:**

- No workspace lookup command, workspace creation, tab movement, grouping manager, focus manipulation, or workspace
  override exposed to models/workflows.
- Limit changes at the runtime/adapter boundary to checking launch identity before listener allocation. Keep workspace
  selection in Herdr. Leave admission, task records, public interfaces, permission integration, history, startup retry
  budgets, early pane ownership, and pane-scoped close unchanged.
- No relocation of existing children or continuous reconciliation after manual parent/tab moves. Use Herdr's supplied
  process environment as parent launch identity, as the existing pane check does.
- No new dependencies, test files, persistent routing state, or recurring acceptance harness.

## Decisions

### 1. Target the parent workspace on the existing creation command

Extend the adapter's captured caller identity with `workspace: process.env.HERDR_WORKSPACE_ID`. Require it alongside the
existing environment flag and pane ID before writing launch files or issuing native commands. Append
`--workspace <workspace>` to the existing `tab create` arguments, retaining cwd, `--no-focus`, binding, and permission
initialization environment.

Appending the pair avoids shifting the binding argument position currently read by native-command fakes in
`test/runtime.test.ts`. Update the complete command expectation in `test/integration.test.ts`; give explicit workspace
identity to every injected managed-parent caller in that file, `test/runtime.test.ts`, and `test/contracts.test.ts`.

Do not derive a workspace by parsing a pane ID, query whichever workspace is visible, or temporarily focus the parent.
The native selector already provides the required destination without extra commands or synchronization. A rejected
workspace-targeted creation follows the existing launch-failure path; never retry without the selector. The returned
root pane remains the sole ownership/start/close target, with no workspace or tab ID added to persisted task details.

### 2. Fail when parent workspace identity is missing

The operator selected an explicit error over a native fallback lookup. Treat both absent and empty workspace values as
missing and identify `HERDR_WORKSPACE_ID` in the diagnostic. For each admitted child, run the adapter's managed-parent
check after the launch cancellation check and before allocating the bridge listener. `Runtime.launch()` calls the
internal `PaneAdapter.checkParent(): void` once, immediately before `listen()`, for both direct and workflow children.
`Herdr.checkParent()` and `Herdr.open()` share one validator for the captured identity. `open()` uses the returned
workspace ID and rejects invalid identity before side effects even when called without preflight. The runtime neither
reads Herdr environment variables nor duplicates the guard. Report rejection on the accepted child task through the
existing startup-failure path. Do not validate at parent initialization or catalog time.

Keeping Herdr's default when identity is missing would preserve the reported defect; discovering the workspace from a
pane would add an unnecessary command and failure surface. A nonempty but invalid/unavailable ID is left to Herdr's
native validation and existing startup diagnostics, without an alternate-workspace fallback.

### 3. Extend existing regression checks and verify the UI boundary separately

- In `test/integration.test.ts`, extend the existing exact command/ownership assertions to require the parent workspace
  for repeated opens and two adapters with different parent workspace identities. Assert each adapter's exact creation
  command selects its own workspace; no simulated visible-workspace state is needed. Retain distinct returned root
  panes, `--no-focus`, cwd/environment, early ownership, and exact pane-scoped close checks.
- Exercise the managed-parent guard at `checkParent()`, including absent and empty workspace IDs with otherwise valid
  identity. Verify `open()` also rejects invalid identity without preflight and retain the native creation/start
  rejection tests, including no retry in another workspace. Use the shared launch-path regression in task 3.1 to check
  that a rejected preflight never reaches the listener or native startup. Update existing adapter fakes at the new
  boundary; don't depend on the test runner being inside Herdr.
- Extend the existing real-adapter direct/queued-workflow startup regression in `test/runtime.test.ts` to assert the
  same workspace selector for both admitted children. Update real-adapter caller fixtures in `test/contracts.test.ts`
  without weakening cancellation, late-acquisition, or shutdown checks.
- Update `README.md` prerequisites and startup behavior with the environment requirement, explicit native selector, and
  placement independent of the visible workspace. Do not claim automatic movement or broader workspace management.

Command fakes prove routing arguments, not native visual behavior. After implementation, perform one bounded,
operator-assisted smoke with the parent in workspace A and workspace B visible: launch direct and workflow children,
including an admission-delayed child, and confirm new tabs in A, none in B, preserved visible workspace/focus, and
unchanged existing panes. Switch to A to inspect the children's native Pi interfaces. If live supervision is
unavailable, leave that smoke unverified rather than treating automated checks as UI acceptance.

## Risks / Trade-offs

- Missing workspace identity now rejects launches that previously defaulted somewhere else → document the new managed-
  parent prerequisite and identify the missing variable in the error, as the operator requested.
- Herdr rejects the selector or destination → preserve existing explicit startup failure; do not retry in the visible
  workspace, create a workspace, or add compatibility machinery.
- Process environment does not track arbitrary manual reparenting → no continuous topology tracking is proposed; this
  change addresses focus-dependent placement for normally managed parent sessions.
- Mocks cannot establish actual workspace/focus effects → verify them in the bounded two-workspace smoke.

## Migration Plan

Deploy the adapter in `src/herdr.ts` and its caller in `src/runtime.ts` together with the test and README updates. Run
the configured tests, type checking, lint, and the bounded native smoke. No stored-data migration is needed.

Roll back the same changes together: reverting `src/herdr.ts` without `src/runtime.ts` leaves `Runtime.launch()` calling
an unavailable `checkParent()` method. Rollback restores default workspace routing for new children, including the
reported bug; existing tabs and recorded pane IDs are unchanged.
