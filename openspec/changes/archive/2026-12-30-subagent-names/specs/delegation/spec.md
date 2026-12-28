# Spec Delta

## MODIFIED Requirements

### Requirement: Task identity and summary records

Each accepted child or workflow SHALL have one opaque string `taskId`. A `TaskSummary` SHALL contain `taskId`, `kind`
(`child` or `workflow`), `parentSessionId`, `status` and `activity`. Child summaries SHALL include `initialName` when
recorded, `connection` when known and `parentTaskId` for workflow children. Stopped summaries SHALL include `cause`.
These fields SHALL retain their meanings across list, inspect, wait and control tools.

#### Scenario: Identify a workflow child

- **WHEN** a workflow launches a child
- **THEN** the child has its own `taskId`, its owning Pi `parentSessionId`, and the workflow's `taskId` as
  `parentTaskId`
- **AND** listing tasks does not confuse the workflow invocation with its child session

#### Scenario: Distinguish children with duplicate names

- **WHEN** a direct child and a workflow child have the same initial name
- **THEN** `shepard_list` pairs that name with each distinct child ID and `shepard_inspect` returns it in each detail
- **AND** the workflow invocation has no `initialName` and the parent still addresses each child by `taskId`

### Requirement: Direct start tool

`shepard_start({agent: string, name: string, prompt: string})` SHALL require a Pi session name, select the installed
`agent` and return `{taskId: string, initialName: string}` on acceptance. No model, instruction, tool-policy, workspace
or session identity override inputs SHALL be exposed. Launch SHALL use the parent's cwd and configured-execution
initialization rules. Acceptance SHALL NOT imply completed initialization or execution.

#### Scenario: Start an agent

- **WHEN** the parent submits `agent: "reviewer"`, `name: "  Check parser tests  "` and a text prompt
- **THEN** it receives the task ID and `initialName: "Check parser tests"` even if the assignment queues
- **AND** the child starts with `Check parser tests` as its Pi session name and `reviewer` as its installed agent

#### Scenario: Direct start has no usable name

- **WHEN** the parent's JSON arguments omit `name` or supply an invalid session name
- **THEN** the tool reports a `name` error before creating a task or starting a child
- **AND** it does not substitute the agent name or prompt

## ADDED Requirements

### Requirement: Recoverable initial child names

At acceptance, Shepard SHALL persist each direct and workflow child's resolved, validated name as immutable
`initialName` in native task history. Child summaries, details and bounded parent reminders SHALL use the recorded name
on the active branch, including after compaction and cold recovery. Shepard SHALL accept legacy records without this
field and SHALL NOT migrate them or invent names.

#### Scenario: Recover names after compaction

- **WHEN** the parent compacts its context with a direct child and a workflow child visible on the current branch
- **THEN** the next parent reminder pairs each included child ID with its recorded initial name
- **AND** if the list is truncated, the reminder keeps its existing bound, task count and inspection reference
- **AND** the full list and inspection results retain the name and task ID together

#### Scenario: Recover only recorded names on the selected branch

- **WHEN** the parent cold-recovers a branch with named children and a legacy child without `initialName`
- **THEN** the named children retain their original names and task IDs, including any duplicates
- **AND** the legacy child remains accessible by ID with no `initialName` in its summary, detail or reminder
- **AND** no task or name is recovered from an abandoned branch

#### Scenario: A malformed name is not a legacy omission

- **WHEN** a child record has an invalid `initialName` such as an unpaired surrogate
- **THEN** normal Shepard replay validation fails rather than repairing the name or treating it as absent

#### Scenario: A later Pi rename does not change task history

- **WHEN** the operator changes a child's Pi session name after acceptance
- **THEN** later child states and parent views retain the accepted `initialName`, not the live name
