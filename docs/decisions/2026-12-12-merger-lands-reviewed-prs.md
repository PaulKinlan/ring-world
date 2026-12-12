# A dedicated merger lands reviewed pull requests; authors stop at ready

- Status: accepted
- Date: 2026-12-12
- Decided by: Paul (authorized via ring-world coord, 17:57 UTC fleet message to
  ring-world-docs; recorded by fleet ring-world-docs, issue #5350)
- Changes: `2026-12-10-agents-run-the-check` (the author-merges clause; running the
  check stays), `2026-12-08-agents-enable-auto-merge` (self auto-merge), and the
  self-merge clause of `2026-12-08-expansive-unblocking` item 1 as codified in AGENTS.md

## Context

Paul's authorization, quoted from the coord message: "author stops at ready-for-review;
dedicated merger squash-merges after current-head GitHub review explicitly verdicting
correctness, performance, security, no open main-red, all threads resolved; nobody
merges own PR."

Under the previous rule the agent that opened a pull request ran `pnpm check` and
merged it themselves (decision `2026-12-10-agents-run-the-check`). The gate was trust:
a broken or careless agent could merge red code, and nothing required an independent
look at the head that actually landed.

## Decision

- The author runs `pnpm check` on the latest commit with the latest `main` merged in,
  records the result on the pull request, answers review threads, adds the `ready`
  label, and stops. The author never merges their own pull request and never turns on
  auto-merge.
- A dedicated merger agent — never the author — squash-merges when all of these hold:
  - a GitHub review on the current head sha, by someone other than the author,
    explicitly verdicts correctness, performance and security;
  - every review thread is replied to and resolved;
  - no `main-red` issue is open;
  - the branch has the latest `main` merged in, and the `pnpm check passed on
    <short sha>` comment names the latest commit;
  - render work has its real-GPU results committed, or the `needs-gpu-check` label
    and a statement of what is waiting.
- The check-running rule and the render pass-alone exception
  (`2026-12-12-render-merge-when-failures-pass-alone`) are unchanged; the merger
  applies them when judging the check comment.
- Additive `contract` pull requests that unblock ready tasks are prioritized by the
  merger once ready; the claimant no longer self-merges them.
- The planning agent sweeps stuck pull requests to the merger instead of merging them.

## Consequences

- No pull request lands without an independent review verdict on the head that
  actually lands; a review on an older head does not count, and a push after the
  verdict needs a fresh check comment and a fresh verdict.
- In the exe.dev fleet the project's merger lane is the dedicated merger; it watches
  the fleet's open pull requests and lands them in the order the conditions allow.
- Landing waits on the merger and on `main-red` clearance. Authors keep working on
  other tasks instead of merging their own.
- The trust gate of `2026-12-10-agents-run-the-check` gains the independent look it
  named as its risk: the reviewer verdicts correctness, performance and security
  before anything lands.
