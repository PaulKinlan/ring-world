# Task files as the spec, one GitHub issue per task for claims

- Status: accepted
- Date: 2026-12-08
- Decided by: Paul

## Context
Open point P1 in `docs/plan/2026-12-08-implementation-plan.md`: where agents claim and
track implementation tasks.

## Decision
Each task is specified in its own file in `docs/tasks/`. When Paul approves kick-off,
each task gets one GitHub issue that links its file. Agents claim a task by assigning its
issue, and progress and status live on the issue and its pull request, never in the file.

## Consequences
Specs stay reviewable and versioned in the repo; claiming never causes a merge conflict.
New tasks are added as a file first, then an issue. Issues are not created before kick-off.
