# Ratify WC2 option (b) for sidekick building

- Date: 2026-12-19
- Actor: `[antigravity]`
- Related: `#7200`, `docs/decisions/2026-12-17-which-brain-builds.md`

## What changed
- Updated `docs/decisions/2026-12-17-which-brain-builds.md` to `Status: accepted`, `Decided by: Paul (2026-12-19)`, recording Paul's ratification of WC2 Option B (on-device for commands + hosted Worker build brain with D1 daily cap and cost meter).
- Updated the WC2 status references in `docs/design/77-sidekick-building.md` and `docs/design/README.md` from open/proposed to accepted.
- Recorded Paul's ratification comment on `#7200` (as well as Option A ratification comments on `#7326` and `#7294`).

## Checks
- Ran `CI=true pnpm check` in an isolated worktree against latest `origin/main`.
