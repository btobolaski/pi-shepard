# Spec Delta

## ADDED Requirements

### Requirement: Bounded child completion reminders

Before Pi would otherwise settle normally on a dispatched child assignment without acknowledged `shepard_complete`
success and with no pending input or prior continuation request, Shepard SHALL add a reminder to the child conversation
to submit the final text using `shepard_complete` and request native continuation. Shepard SHALL issue at most three
reminders per assignment. Reminders SHALL NOT record a task outcome.

#### Scenario: A child omits explicit completion

- **WHEN** a child would settle normally without acknowledged completion and still has reminders available, with no
  pending input or prior continuation request
- **THEN** Shepard adds one reminder to the child conversation and asks Pi to continue without requiring the parent to
  send guidance

#### Scenario: Pending input takes precedence

- **WHEN** Pi reports pending input, even a context-only note that will not trigger another turn
- **THEN** Shepard skips the reminder without spending the budget, even if the child goes idle

#### Scenario: Completion succeeds before the budget is exhausted

- **WHEN** the parent accepts a child's `shepard_complete` call and the child receives the acknowledgement before
  settlement
- **THEN** Shepard sends no further reminders, including on later interaction in the retained child session
- **AND** the parent's recorded response remains the sole result

#### Scenario: Completion fails on a live connection

- **WHEN** `shepard_complete` fails while the child remains connected and its assignment is still unfinished
- **THEN** the failed call does not disable, reset, or spend the remaining reminders

#### Scenario: Three reminders do not produce completion

- **WHEN** a child whose assignment is still running would settle normally again after using all three reminders
- **THEN** Shepard sends no fourth reminder and lets Pi settle normally
- **AND** the task stays `running` and retains its admission slot; no terminal outcome is sent to the parent or waiting
  workflow
- **AND** manual guidance and explicit completion remain available, without replenishing the reminder budget

#### Scenario: Native execution or the binding ends

- **WHEN** the child hits a terminal native error, is aborted, or loses its connection to the owning parent
- **THEN** Shepard does not inject a reminder for that event and preserves the existing error, cancellation, or
  disconnect behavior

#### Scenario: The child reloads

- **WHEN** an already-dispatched child reloads into a fresh binding without another assignment dispatch
- **THEN** Shepard does not restart the automatic reminders or replay the assignment

## MODIFIED Requirements

### Requirement: Activity and connection are independent

`activity` SHALL be `working`, `idle`, `waiting_for_parent`, `waiting_for_permission`, or `unknown`, based on
observations. Child `connection` SHALL be `connected`, `disconnected`, or `unknown` when reported. Task outcome,
connection, activity, and native resource lifetime SHALL be independent: idle does not mean completed, an absent pane or
terminal does not prove process exit, and lost communication does not establish a successful outcome.

#### Scenario: Child becomes idle without completing

- **WHEN** an unfinished child reaches normal Pi settlement after any applicable completion reminders
- **THEN** its task remains running with observed idle activity, not completed
