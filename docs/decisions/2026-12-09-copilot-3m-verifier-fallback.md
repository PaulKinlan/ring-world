# Shorten Copilot review wait to 3 minutes when CI check and independent verifier pass

- Status: accepted
- Date: 2026-12-09
- Decided by: Paul (answering `docs/questions/2026-12-09-copilot-15m-fallback.md`)
- Supersedes: wait duration in `docs/decisions/2026-12-08-rr2-review-before-merge.md` when an independent `@verifier` audit has passed

## Decision
When both the required `check` CI workflow AND an independent `@verifier` audit have passed on the latest commit, the Copilot automated review wait shortens from **15 minutes to 3 minutes** (180 s). Any Copilot review arriving within 3 minutes (or post-merge, handled via follow-up PR) is still answered and resolved; single-agent PRs without an independent verifier continue to observe the standard review wait.

## Consequences
- Cuts median code PR merge latency from ~15.7 min to ~4–5 min while preserving full CI + independent multi-auditor verification.
