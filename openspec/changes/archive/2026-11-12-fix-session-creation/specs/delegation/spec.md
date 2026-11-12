# Spec Delta

## MODIFIED Requirements

### Requirement: Interactive background children

The system SHALL launch admitted direct and workflow child tasks as normal interactive Pi sessions, each in the root
pane of a new, separate Herdr tab, without changing focus or splitting existing panes. The parent SHALL receive a task
reference without waiting for completion. Inspection and human interaction SHALL use the child's native Pi TUI. Beyond
this per-child tab placement, Herdr's sidebar organization and workspace grouping SHALL remain outside Shepard's
responsibilities.

#### Scenario: Parent continues during delegation

- **WHEN** a parent starts an installed agent with a prompt
- **THEN** it receives a task reference and can continue independent work
- **AND** the operator can inspect and interact with the child in its native Pi TUI

#### Scenario: Concurrent direct children have independent tabs

- **WHEN** a parent launches multiple admitted direct children
- **THEN** every child occupies the root pane of a different new Herdr tab
- **AND** launching those children does not split the parent or any existing child pane
- **AND** launch does not switch focus to the new tabs

#### Scenario: Workflow children use the same independent placement

- **WHEN** a workflow launches multiple admitted children while another direct child remains open
- **THEN** each workflow child receives its own new tab rather than sharing the parent's or another child's tab
- **AND** launch preserves focus and leaves existing pane layouts unchanged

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

- **WHEN** Herdr cannot create a child's separate tab
- **THEN** the task exposes the launch failure through the existing startup diagnostics
- **AND** Shepard does not fall back to splitting an existing pane
