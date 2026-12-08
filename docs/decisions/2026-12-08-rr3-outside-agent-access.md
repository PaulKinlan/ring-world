# Outside tools run as Paul and claim a task with a draft pull request

- Status: accepted
- Date: 2026-12-08
- Decided by: Paul (card RR3)

## Context
Question `docs/questions/2026-12-08-rr3-outside-agent-access.md`, from finding 3 of
`docs/reviews/2026-12-08-agent-readiness-review.md`.

## Decision
Non-Claude tools work with Paul's own GitHub login, as the Claude threads do. A claim is three things: the issue is assigned, a comment says "Claimed by <tool and model>, <time>", and a draft pull request is opened within 30 minutes. The draft pull request is the lock: a claim without one after 30 minutes is free to take.

## Consequences
No new accounts or tokens. `AGENTS.md` "How to take and finish a task" is updated, along with the onboarding defaults in findings 9 and 10 of the review (a ready list from `pnpm tasks`, a quickstart, pointer files for other tools, a pull request template, questions for Paul on the task's issue).
