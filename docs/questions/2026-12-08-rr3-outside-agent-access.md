# RR3: How do non-Claude tools get access to the repo and claim tasks?

- Status: answered (see ../decisions/2026-12-08-rr3-outside-agent-access.md)
- Asked: 2026-12-08 by Claude (Fable 5.2), for the agent readiness review
- Blocks: the first outside agent

## Context
Finding 3 in `docs/reviews/2026-12-08-agent-readiness-review.md`, which has the evidence.

## Options
a) They run with Paul's own GitHub login, as the Claude threads do. A claim is: assign the issue, comment which tool and model, and open a draft pull request within 30 minutes.
b) One bot account per tool, added as collaborators with write access.
c) Forks only: no previews, labels or self-assignment; the merger does those by hand.

## Recommendation
Option a. No new accounts, and the draft pull request makes a claim visible and datable whoever holds it.
