# Design

## Context

See `proposal.md` for motivation and `specs/configured-execution/spec.md` for the behavior contract. This design is
needed because the retry budget and cancellation boundary span the native adapter and runtime.

`src/herdr.ts` currently snapshots instructions, creates one no-focus tab, validates its root pane, calls
`owned(paneId)`, and issues one `agent start`. Its injected command function is also the existing adapter-test seam; the
default runner uses `execFile` with a 35-second timeout and rejects native command errors carrying stderr.
`Runtime.openNative` supplies the ownership callback, and `Runtime.launch` starts the separate 30-second initialization
wait only after the adapter returns.

A supervised native trace on 2026-11-13 captured a stable terminal ID and a successful process-info response with shell
PID 1768220 but foreground group 1768248 running `direnv export json`, Bash, and Nix. Herdr rejected agent start before
injection, and its own initialization predicate rejected retry eligibility because the shell did not own that foreground
group. Nushell owned the foreground again after initialization. This confirms the mechanism for that reproduction, not
the exact predicate in each earlier untraced smoke failure.

The existing delegation contract joins commands already handed off and does not promise their cancellation, process
termination, automatic pane cleanup, or replay of failed assignments. Those limits remain intact.

## Goals / Non-Goals

**Goals:**

- Reuse Herdr's authoritative availability check, with retries confined to the freshly created pane for the same
  starting child.
- Bound attempts plus delays without turning one startup operation into an unbounded sequence of independently timed
  commands.
- Preserve cancellation identity, partial-start ownership, and current initialization/dispatch semantics.

**Non-Goals:**

- Changes to Herdr, shell initialization, operator configuration, public settings, or dependencies.
- Prompt matching, process-list polling, a custom shell-readiness detector, or an initial unconditional sleep.
- Retrying tab creation, accepted launches, assignments, task outcomes, native aborts, or ambiguous failures.
- Cancelling an in-flight native command or guaranteeing that a shell has displayed its first prompt beyond Herdr's
  native availability semantics.

## Decisions

### 1. Put the retry loop around agent start in Shepard's adapter

Keep the one-time instruction snapshot, tab creation, root-pane validation, and ownership callback before the retry
loop. Build the agent-start arguments once and reuse them unchanged. Both direct starts and workflow `ctx.run` already
funnel through `Runtime.start` and the same adapter; add no entry-point-specific retry policy or extra task records.

Attempt immediately. Retry only an ordinary native error exit (code 1, without timeout, kill, or signal termination)
whose complete stderr parses as JSON with `error.code` exactly `agent_pane_busy`. Check the native exit classification
as well as the JSON: timeouts, killed/signalled subprocesses, transport errors, invalid success JSON, other native
codes, missing/malformed stderr, and text merely mentioning busy remain non-retryable. Let the existing command-error
path retain actionable native details; no general-purpose error or retry framework is needed.

A busy rejection precedes command injection. Other errors can occur after Pi started, so retrying them risks another
launch. On success, leave the loop permanently. The existing session/permission handshake, not the retry loop,
authorizes assignment dispatch.

**Alternatives:** Retrying every error is unsafe; polling process state duplicates Herdr's guard and introduces another
observation-to-start gap; prompt regexes depend on operator configuration; changing Herdr assigns the caller's
sequencing responsibility to the wrong project.

### 2. Reuse one 35-second agent-start budget

Start a monotonic deadline immediately before the first agent-start attempt. Preserve the separate 35-second tab-create
and pane-close bounds. Extend the existing injected command seam only enough to pass the remaining subprocess timeout;
the production runner must use that value rather than its default for start attempts.

Use a fixed 100 ms retry delay, capped by the remaining budget, through Node's cancellable timer facility. This is a
pacing choice, not a public setting or a delay before the first attempt. Recompute remaining time after every command
and delay, and check again immediately before a subprocess handoff. Pass a positive integer timeout no greater than the
remaining allowance; if less than one millisecond remains, expire instead of passing zero, which disables `execFile`'s
timeout.

On busy-budget exhaustion, report exhaustion together with the last native busy cause. On another failure, propagate
that failure without another attempt. Preserve the existing known pane/session diagnostics and retain the pane for
explicit close.

This is a command-operation budget, not a whole-launch deadline: snapshot work and tab acquisition precede it, and the
existing 30-second session/bridge/permission wait follows successful startup. Do not change Herdr's `--timeout` or reset
the caller budget when Herdr performs its own retries.

**Alternatives:** A fresh 35 seconds for each retry makes startup unbounded; a retry-count cap varies with command
latency; consuming the permission-readiness wait changes its existing purpose.

### 3. Carry cancellation to the retry boundary, not into execFile

Pass the existing child-initialization and parent-lifetime cancellation state from `Runtime.openNative` into
`PaneAdapter.open`. Use their combined signal to check before the first attempt, before every retry, and during the
delay. No model-facing launch input changes.

Do not pass this cancellation signal to `execFile`: an already-handed-off command still belongs to the parent and must
settle under its remaining timeout. If it returns busy after cancellation, do not retry. Preserve unexpected non-busy
errors even when cancellation happened concurrently so `Runtime.launch` can still diagnose native failures after an
immutable terminal outcome.

An aborted retry delay must propagate the supplied signal's original reason, not a newly synthesized timer error.
`Runtime.launch` distinguishes expected cancellation by reason identity; masking that identity would create false
startup-failure diagnostics. Keep the existing early ownership callback and late-acquisition behavior intact, including
claiming a pane before observing cancellation.

Stop, interrupt, close, workflow cancellation, pre-dispatch terminal outcomes, and parent retirement already retire
initialization through existing controllers. Reuse those paths; do not add lifecycle states, retry persistence, or
stronger branch-publication rules. Explicit close still calls `pane close` only for the known owned pane, and disposal
joins actual pending operations.

**Alternative:** Killing the CLI on cancellation cannot prove Pi was not launched and would strengthen native
cancellation semantics beyond this change.

### 4. Extend existing tests and clarify existing documentation

Use `test/integration.test.ts`'s injected command seam for native-shaped failures, identical arguments across retries,
ownership ordering, declining command timeouts, and no extra tab/close calls. Put native-error classifier variants in
one labeled case table sharing a test body. Use the existing Node test tools to control time and delays without waiting
35 seconds; do not add a timing framework or new test files. Exercise the actual busy-classification path, not a fake
adapter that implements its own retry policy.

Extend existing integration/runtime/contract tests with focused signal-level cases for pending-delay and in-flight
cancellation, plus one representative end-to-end control proving the combined signal reaches the adapter. Keep existing
stop/interrupt/close/workflow/reload/quit plumbing coverage rather than multiplying each new retry test by cancellation
source. Preserve readiness-clock placement and equivalent direct/workflow behavior. Existing early-readiness
invalidation and exact-session permission tests remain regression coverage, not a new permission lifecycle.

Update `README.md`'s startup section: only rejected pre-launch busy attempts are retried. Its non-replay statements for
assignment/message handoffs, terminal outcomes, and disposal remain true. Include budget-exhaustion diagnostics with the
last busy cause and retained pane/session references. Describe the shared start budget separately from the
readiness-only wait.

## Risks / Trade-offs

- **Long shell startup still exceeds 35 seconds:** report exhaustion and retain references; no promise of eventual
  startup or timeout increase is made.
- **A late attempt launches Pi but exhausts its remaining command time:** treat the timeout as ambiguous, never retry
  it, and retain ownership. This budget does not reserve a fresh full Herdr interactive-readiness wait for each late
  attempt.
- **A busy condition is permanent or caused by another occupant:** it can now delay failure until the shared budget
  expires. Restrict retries to the newly owned starting pane and keep Herdr's guard authoritative; do not claim to
  identify direnv from the error code. Native non-busy failures such as a missing pane still fail immediately, without
  replacement tabs.
- **A cancellation race masks a real native error:** keep non-busy errors diagnostic while busy-delay cancellation
  preserves the existing terminal outcome and original cancellation reason.
- **Automated checks do not establish native TUI or approval behavior:** validate the retry policy with automated
  regressions, as README's Verification policy requires for later changes. The earlier supervised trace establishes the
  reproduced failure mechanism, not a post-fix smoke pass. This change adds no manual acceptance task or smoke
  configuration; any separate live diagnostic must be explicitly requested and supervised.

## Migration Plan

No data or configuration migration is required. Implement the adapter/runtime changes, existing-test extensions, and
documentation together. Rollback restores fail-fast busy handling; it does not close retained child panes or rewrite
task history.
