# Fix #7249: Pre-register experimental sidekick-build flag ahead of #7205

- Date: 2026-12-19
- Actor: `[antigravity]`
- Issue: `#7249` (unblocks downstream `sidekick-build` flag consumers ahead of `#7205`)

## What changed
- Added `apps/web/src/flags/sidekick-build.ts` registering `SIDEKICK_BUILD_FLAG = 'sidekick-build'` (`stage: 'experimental'`, `ownerIssue: 7205`, `hub.implies: ['sidekick']`, off by default, zero runtime boot cost).
- Added unit tests in `apps/web/src/flags/sidekick-build.test.ts` verifying Flag Hub registry discovery, lifecycle metadata validity, default-off behaviour, and explicit opt-in / opt-out semantics.
- Updated `README.md` generated flags table via `pnpm --filter @arcward/web flags:doc`.
- Noted the pre-registration in `docs/tasks/web-sidekick-build-integration.md` so `#7205` wires full integration into the existing flag file.

## Checks
- Ran `pnpm --filter @arcward/web flags:doc` and `CI=true pnpm check` in `/tmp/arcward-wt-decisions-ratchets` against latest `origin/main`.
