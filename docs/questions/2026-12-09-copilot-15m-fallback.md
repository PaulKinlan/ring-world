# Should code PRs shorten or replace the 15-minute Copilot review wait when Copilot does not respond?

- Status: answered (see `docs/decisions/2026-12-09-copilot-3m-verifier-fallback.md`)
- Asked: 2026-12-09 by antigravity (`gemini-4-neon-xhigh`), for dev-flow retrospective (`docs/log/2026-12-09-dev-flow-retrospective.md`)
- Blocks: nothing yet (work continues under the 15-minute rule in `docs/decisions/2026-12-08-rr2-review-before-merge.md` until Paul decides)

## Context

Decision `2026-12-08-rr2-review-before-merge` (`AGENTS.md` step 9) requires every code PR to wait up to 15 minutes after the last push for GitHub Copilot's automated review before enabling auto-merge. Across 133 recent code PRs (`docs/log/2026-12-09-dev-flow-retrospective.md`), Copilot posted `0 / 133` reviews (exhausted quota / non-response), making `p50` PR lead time `15.7 min` even though `check` CI completes in `3.8 min`. Meanwhile, an independent swarm `@verifier` agent already audits every diff before merge.

## Options

a) **Shorten the Copilot wait to 3 minutes when `@verifier` has passed and `check` is green (Recommended).** If Copilot posts within 3 minutes (or later, handled via follow-up PR per `AGENTS.md`), every thread is still answered and resolved; if Copilot is silent after 3 minutes and both `check` CI and an independent verifier audit pass, the PR may auto-merge immediately.
b) **Allow immediate auto-merge once `check` is green and an independent `@verifier` agent passes (no Copilot timer).** Eliminates the wait completely for swarm PRs; single-agent sessions without a separate verifier still wait 5 minutes for Copilot.
c) **Keep the current 15-minute Copilot wait unchanged.** Preserves `2026-12-08-rr2-review-before-merge` verbatim at the cost of `~12 min` idle latency per code PR while Copilot automated review is unavailable.

## Recommendation

Option **a** (3-minute fallback when `check` CI and an independent verifier audit both pass). It cuts median PR merge latency from `15.7 min` to `~4–5 min` when Copilot is offline while still catching prompt Copilot reviews automatically when quota resets. Work continues under the current 15-minute rule until Paul chooses.
