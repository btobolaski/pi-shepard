# Spec Delta

## MODIFIED Requirements

### Requirement: Workflow notifications follow task ownership

Workflow child outcomes SHALL reach the workflow and remain inspectable without a parent notice. Blocking questions
SHALL request a turn and release matching waits. Progress SHALL use the next turn. For each visible direct child
outcome, Shepard SHALL request one follow-up at parent settlement or immediately outside a run. A successful
`shepard_wait` or `shepard_inspect` returning that child's terminal detail before handoff SHALL suppress that notice.
Shepard SHALL NOT recall or replay notices.

#### Scenario: Four workers finish

- **WHEN** four workflow children complete and the workflow returns their aggregate report
- **THEN** no child completion queues a separate parent message
- **AND** the workflow receives the outcomes and the parent can inspect each visible child response

#### Scenario: The workflow handles a non-successful step

- **WHEN** a workflow child fails or stops
- **THEN** the workflow receives the terminal outcome without a separate child status notification to the parent

#### Scenario: The workflow needs a decision

- **WHEN** a workflow child reports progress and then asks a blocking question
- **THEN** progress does not start a turn, but the question requests a follow-up with the child and question IDs
- **AND** a parent waiting on the workflow receives the question and can reply to that child

#### Scenario: A direct child completes alongside a workflow

- **WHEN** a direct child and a workflow finish during a parent run and the parent reads only the workflow result
- **THEN** Shepard requests a follow-up only for the unread, visible direct child at `agent_settled`

#### Scenario: The parent reads all direct child results

- **WHEN** direct children finish during a parent run and successful `shepard_wait` or `shepard_inspect` calls return
  each child's terminal detail before settlement
- **THEN** Shepard submits no terminal follow-up for those children during the run or at settlement
- **AND** the outcomes remain inspectable without closing any child session

#### Scenario: A wait returns several outcomes

- **WHEN** three visible direct children complete, fail and stop respectively during one parent run
- **AND** a single wait returns the completed and failed children's terminal details before settlement
- **AND** no wait or inspect returns the stopped child's terminal detail before settlement
- **THEN** Shepard requests a follow-up only for the stopped child at settlement

#### Scenario: The parent has not read the outcome

- **WHEN** two visible direct children finish during a run and the parent only lists tasks, uses control tools, cancels
  a read or receives nonterminal details
- **THEN** Shepard waits through any intermediate `agent_end` and requests one follow-up per child at `agent_settled`

#### Scenario: A direct child finishes outside a parent run

- **WHEN** a visible direct child finishes outside a parent run
- **THEN** Shepard requests a follow-up immediately and a later read neither recalls nor repeats it

#### Scenario: A pending notice loses its destination

- **WHEN** a direct child finishes during a run and its reference is absent from the selected branch at handoff, or the
  parent session shuts down or is replaced before handoff
- **THEN** Shepard sends no notice for that outcome and does not replay it when the task is visible again

#### Scenario: A finished child still needs a reply

- **WHEN** a direct child reports progress and asks a blocking question after completion during a parent run
- **THEN** Shepard queues progress for the next turn and immediately requests a follow-up for the question
- **AND** the outcome notice stays pending until settlement unless a wait or inspect returns the terminal detail

#### Scenario: A question releases a wait that also returns an outcome

- **WHEN** a wait returns `reason: question` and includes a direct child's terminal detail before handoff
- **THEN** Shepard suppresses that child's pending outcome notice without suppressing the question or any outcome not
  returned by the wait
