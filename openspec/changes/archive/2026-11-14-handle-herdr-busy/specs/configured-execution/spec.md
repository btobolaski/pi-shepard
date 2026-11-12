# Spec Delta

## ADDED Requirements

### Requirement: Retry rejected native starts in the owned pane

For direct and workflow children, Shepard SHALL retry only a structured native `agent_pane_busy` rejection while the
assignment remains starting and uncancelled. Attempts SHALL reuse the already-owned root pane and unchanged launch
identity/configuration. Other or unclassifiable failures SHALL NOT be retried. This SHALL NOT replay a task outcome,
assignment, or message handoff.

#### Scenario: Shell initialization temporarily owns the foreground

- **WHEN** the new tab's shell is initializing and Herdr rejects agent start with `agent_pane_busy`
- **THEN** the child remains starting and Shepard retries the same start after a bounded delay while its startup budget
  and cancellation state permit
- **AND** it creates no replacement tab and preserves the existing pane ownership, session ID, model, instructions, and
  tool configuration

#### Scenario: A retried start succeeds

- **WHEN** Herdr accepts a subsequent start attempt in the owned pane
- **THEN** Shepard stops retrying and continues the existing initialization handshake
- **AND** it submits the assignment only after current exact-session readiness, without another start or assignment
  replay

#### Scenario: Direct and workflow launches share busy handling

- **WHEN** an admitted direct child and workflow child each encounter rejected busy starts
- **THEN** each uses the same retry rules with its own pane, identity, and startup budget
- **AND** neither creates extra child assignments or changes shared admission accounting

#### Scenario: Failure does not establish a rejected busy start

- **WHEN** startup fails with another native error, invalid or missing error JSON, plain text mentioning busy, transport
  failure, a subprocess timeout, or signal termination
- **THEN** Shepard reports the failure without another start attempt
- **AND** it does not assume Pi was never launched after an ambiguous failure

#### Scenario: Tab creation fails

- **WHEN** tab creation fails or does not return a valid root pane reference
- **THEN** this retry policy does not repeat tab creation or fall back to another pane layout

### Requirement: Shared native start budget

Agent start SHALL have one 35-second command budget covering all attempts and retry delays, beginning with the first
attempt. Each subprocess attempt SHALL be bounded by the remaining budget, which SHALL NOT reset on busy errors. Tab
creation SHALL retain its separate command bound; the existing 30-second session/bridge/permission readiness wait SHALL
begin only after native startup succeeds.

#### Scenario: Busy responses exhaust the budget

- **WHEN** rejected busy attempts and delays consume the agent-start budget
- **THEN** Shepard starts no further attempt and reports startup budget exhaustion with the last busy cause and known
  pane/session references
- **AND** the task fails unless an earlier terminal outcome is already immutable, and the owned pane is not
  automatically closed

#### Scenario: An attempt starts with only part of the budget remaining

- **WHEN** a retry is eligible before the budget expires
- **THEN** its subprocess receives only the remaining positive command timeout, not a fresh 35 seconds
- **AND** a resulting timeout is not retried even if that attempt may already have started Pi

#### Scenario: Delay or scheduling reaches the deadline

- **WHEN** the retry delay settles or execution resumes at or after the shared deadline
- **THEN** no further start subprocess is handed off
- **AND** an exhausted or sub-millisecond remaining budget cannot become a zero timeout that disables the subprocess
  bound

#### Scenario: Native startup is followed by independent initialization

- **WHEN** a busy start eventually succeeds within its command budget
- **THEN** the existing 30-second readiness-only wait starts afterward rather than being consumed by tab creation or
  busy retries
- **AND** existing references to native-command bounds mean tab creation's separate allowance and agent start's one
  shared retry budget, not a fresh allowance for each start attempt
- **AND** no new whole-launch deadline, permission policy, or process-termination guarantee is introduced

### Requirement: Cancel pending native start retries

Cancellation or parent retirement SHALL prevent further native start attempts and release any pending retry delay. A
command already handed off SHALL remain owned and joined under its remaining command bound, without promising its
cancellation or Pi termination. Known pane/session references and the first terminal outcome SHALL be preserved;
explicit close SHALL remain pane-scoped.

#### Scenario: Cancel during the retry delay

- **WHEN** stop, interrupt, close, workflow cancellation, or parent retirement cancels a starting child while it awaits
  another attempt
- **THEN** the delay releases without handing off another start
- **AND** existing cancellation, ownership, diagnostics, and explicit close rules apply rather than recording a new
  startup timeout

#### Scenario: Cancellation precedes a busy result from an in-flight command

- **WHEN** cancellation occurs while a start command is outstanding and that command later reports busy
- **THEN** Shepard joins the outstanding command but schedules no retry
- **AND** it retains the existing terminal outcome and known pane/session references without claiming process
  termination

#### Scenario: Cancel before the first start attempt

- **WHEN** cancellation or retirement is observed after a pane is acquired but before the first start is handed off
- **THEN** the pane is claimed and its reference is preserved, but no start attempt is issued
- **AND** no automatic pane closure is added
