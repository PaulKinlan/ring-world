# Paul's computer is the GPU lab; render tasks split what agents check from what needs a real GPU

- Status: accepted
- Date: 2026-12-08
- Decided by: Paul (card RR4)

## Context
Question `docs/questions/2026-12-08-rr4-real-gpu-checks.md`, from finding 4 of
`docs/reviews/2026-12-08-agent-readiness-review.md`.

## Decision
Each render task's definition of done is split into two lists: "the agent checks" (tests, a low-resolution software-rendered screenshot compared with a stored one, CPU time) and "needs a real GPU" (frame times, full-resolution screenshots, a short capture, and the comparison of drawn ground against walked ground). The second list is run by one command (`pnpm bench --gpu-check <task>`) on Paul's computer, by Paul or by an agent through a linked session, and the results are committed to the pull request. Pull requests waiting for it carry a `needs-gpu-check` label and are batched.

## Consequences
Render task files are amended before they are claimed, and `bench-harness` gains the `--gpu-check` command. Numbers from software rendering are never reported as performance. A self-hosted GPU runner for `main` and nightly stays open as a later step.
