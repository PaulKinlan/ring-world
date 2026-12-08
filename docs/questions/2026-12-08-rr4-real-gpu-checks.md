# RR4: How is the picture and the real frame rate checked, given that agents only have software rendering?

- Status: answered (see ../decisions/2026-12-08-rr4-real-gpu-checks.md)
- Asked: 2026-12-08 by Claude (Fable 5.2), for the agent readiness review
- Blocks: the definition of done of every render task

## Context
Finding 4 in `docs/reviews/2026-12-08-agent-readiness-review.md`, which has the evidence.

## Options
a) Paul's computer is the GPU lab. Each render task's done list is split into what the agent checks and what needs a real GPU; the second part is one command run on Paul's machine, results committed to the pull request.
b) A self-hosted GitHub runner with a GPU, for `main` and nightly runs only.
c) Move to an organisation and pay for hosted GPU runners.
d) Software screenshots only until the M1 review.

## Recommendation
Option a. It works today and makes the limits honest in the task files; (b) is the natural next step.
