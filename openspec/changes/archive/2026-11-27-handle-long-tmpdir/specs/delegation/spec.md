# Spec Delta

## ADDED Requirements

### Requirement: Child bridges tolerate long temporary directory paths

Shepard SHALL provide each admitted child with a distinct, reachable private endpoint even when the parent’s `TMPDIR` is
too long to use in a Unix socket pathname. This SHALL NOT require changing `TMPDIR` or configuring another location.

#### Scenario: Two active children under a long TMPDIR

- **WHEN** a parent with such a `TMPDIR` requests two children and both are admitted concurrently
- **THEN** both children can connect to their assigned endpoints and exchange task-specific messages with the parent
- **AND** the parent receives each message for its intended task without either connection displacing the other
