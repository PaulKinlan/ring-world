# Design, questions and decisions are all logged in the repo

- Status: accepted
- Date: 2026-12-08
- Decided by: Paul

## Context
Many agents and tools now work on the project in parallel. Paul asked that it be clear
how agents work together (take an issue, and so on) and that design docs, questions and
decisions are all logged.

## Decision
`AGENTS.md` states the workflow: claim a task's GitHub issue, work inside the task's
files, open a pull request that closes the issue, do not merge it yourself. Every design
change goes in `docs/design/`, every question for Paul in `docs/questions/` (one file
each), every decision in `docs/decisions/`, and every working session in `docs/log/`.

## Consequences
Nothing important lives only in a conversation, an issue comment or a pull request
description. Questions get a file before they are asked. An agent that receives Paul's
answer writes the decision record.
