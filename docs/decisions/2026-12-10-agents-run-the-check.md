# Agents run the check; no CI on GitHub Actions

- Status: accepted
- Date: 2026-12-10
- Decided by: Paul (card, 10:21 UTC)
- Supersedes: the required `check` status in `2026-12-08-rr1-merge-gate`, and the wait for
  the automated review in `2026-12-08-rr2-review-before-merge`

## Context
Paul asked to remove GitHub Actions because of cost ("100's of dollars a day"). In the
24 hours before, about 1,444 pull requests were opened and the PR checks, Main and Main
red workflows ran thousands of times. The repo is public, and GitHub reported 0 billable
minutes on its runs afterwards, but Paul had already turned Actions off himself and his
bill named Actions as the cost, about $500 a day. Copilot code review also had a cost,
and Paul does not need it. Claude sessions cannot post
commit statuses, so "agents post a `check` status" was not possible.

Options on the card: agents check with no required status (chosen); Cloudflare Workers
Builds runs `pnpm check` and its check run becomes required (independent, but billed per
build minute past 6,000 a month); turn Actions back on.

## Decision
- The PR checks, Main, Main red and Nightly workflows are disabled and removed.
- No automated (Copilot) code review: agents do not request or wait for one. Review
  threads that people or agents leave are still answered and resolved before merge.
- The agent that opens a pull request runs `pnpm check` on its latest commit, with the
  latest `main` merged in, comments `pnpm check passed on <short sha>` with the output
  summary, then merges (squash). `AGENTS.md` says exactly how.
- The `Check` ruleset drops its required status check. It keeps squash only, no
  deletion or force push, and required review-thread resolution.
- `pnpm check` stays lean (Paul's ask, and card 10:29 UTC "Only packages you changed"):
  it measures "affected" from the merge base with `origin/main`; browser tests run only
  in packages whose own files changed, packages that depend on them run Node tests only
  (`ARCWARD_NODE_ONLY=1`); test packages run on half the cores; it prints the slowest
  test files but never fails on wall-clock time. `pnpm check --all` runs everything.
- `main-red` issues are opened by hand when Cloudflare's production build of `main`
  fails or anyone finds `pnpm check` failing on a fresh `main`.

## Consequences
The gate is now trust: a broken or careless agent can merge red code. Cloudflare still
refuses to deploy a `main` that does not build. Nightly benchmarks no longer run by
themselves. If breakage on `main` becomes common, revisit with the Cloudflare option.
