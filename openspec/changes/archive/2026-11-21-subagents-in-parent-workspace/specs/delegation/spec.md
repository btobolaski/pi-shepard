# Spec Delta

## MODIFIED Requirements

### Requirement: Interactive background children

The system SHALL launch each admitted direct or workflow child as an interactive Pi session in the root pane of a new
Herdr tab in its parent's existing workspace, without changing focus or splitting panes. The parent SHALL receive a task
reference without waiting for completion. Inspection and interaction SHALL use the child's native Pi TUI. Other Herdr
sidebar and workspace organization SHALL remain outside Shepard's responsibilities.

#### Scenario: Parent continues during delegation

- **WHEN** a parent starts an installed agent with a prompt
- **THEN** it receives a task reference and can continue independent work
- **AND** the operator can inspect and interact with the child in its native Pi TUI

#### Scenario: Concurrent direct children have independent tabs

- **WHEN** a parent launches multiple admitted direct children
- **THEN** every child occupies the root pane of a different new Herdr tab in the parent's workspace
- **AND** launching those children does not split the parent or any existing child pane
- **AND** launch does not switch focus to the new tabs

#### Scenario: Workflow children use the same independent placement

- **WHEN** a workflow launches multiple admitted children while another direct child remains open
- **THEN** each workflow child receives its own new tab in the parent's workspace rather than sharing the parent's or
  another child's tab
- **AND** launch preserves focus and leaves existing pane layouts unchanged

#### Scenario: Launch targets each parent's workspace, not the visible workspace

- **WHEN** parents in workspaces A and B launch direct or workflow children while the operator views either workspace
- **THEN** each child tab is created in its own parent's workspace, even when that workspace is not visible
- **AND** the visible workspace and focused tab remain unchanged
- **AND** neither launch relocates existing tabs or creates a workspace

#### Scenario: Focus changes while children wait for admission

- **WHEN** direct or workflow children are queued for a parent in workspace A and the operator switches to workspace B
  before those children are admitted
- **THEN** their eventual tabs are created in workspace A
- **AND** launch does not switch the operator away from workspace B

#### Scenario: Native child activity remains inspectable during parallel execution

- **WHEN** multiple direct or workflow children are active on a terminal large enough for an unsplit native Pi TUI,
  including when no permission approval is pending
- **THEN** the operator can switch among the children's tabs to inspect each child's ongoing activity and native
  conversation/tool output
- **AND** launching additional children does not reduce existing panes' available rows or require resizing or cancelling
  sibling tasks to inspect their activity

#### Scenario: Native approval interfaces remain usable during parallel execution

- **WHEN** concurrent direct or workflow children require human permission decisions on a terminal large enough for the
  native approval interface in an unsplit tab
- **THEN** launching additional children does not reduce the parent or existing child panes' available rows
- **AND** the operator can switch to the tab hosting the native permission interface and interact with the decision
  controls without resizing or cancelling sibling tasks
- **AND** pi-permission-system continues to own approval routing and decisions

#### Scenario: Tab creation fails

- **WHEN** Herdr cannot create a child's separate tab in the parent's workspace
- **THEN** the task exposes the launch failure through the existing startup diagnostics
- **AND** Shepard does not fall back to splitting an existing pane or creating a tab in another workspace

## ADDED Requirements

### Requirement: Parent workspace identity is required

Child launch SHALL require a nonempty `HERDR_WORKSPACE_ID` from the managed parent environment. Missing workspace
identity SHALL produce an actionable startup error identifying the missing value before tab creation or agent startup.
Shepard SHALL NOT substitute the visible workspace or discover an alternative destination when this identity is absent.

#### Scenario: Missing parent workspace identity

- **WHEN** a managed parent has `HERDR_ENV=1` and `HERDR_PANE_ID` but no `HERDR_WORKSPACE_ID` or an empty value
- **THEN** an admitted direct or workflow child fails with a diagnostic identifying `HERDR_WORKSPACE_ID`, even if the
  bridge listener would also fail to start
- **AND** no child tab is created and no child agent is started
