# Fix #432: Wire `MainToSim` `setFlySpeed` and `debugHop` in `@arcward/sim` and drop `#327` workaround

- **Date:** 2026-12-08
- **Tool / model:** Antigravity (`auto`)
- **Issue:** #432, #434 (follow-up to `#327` PR #345 and `#358` PR #422; removes the lazy `import('@arcward/sim')` + 1000 ms `vi.waitFor` ground-hop flake tracked in `#434`)
- **Branch:** `antigravity/feat-432-wire-sim-fly-speed-hop`
- **Contracts changed:** None (`MainToSim` `setFlySpeed` and `debugHop` already landed in PR #422 `2a0de77`).

## Changes
- `packages/sim/src/fly/fly.ts`: extracted `setFlySpeed(fly, speedLog10)` clamping finite values to `[MIN_SPEED_LOG10, MAX_SPEED_LOG10]` (reused by `applyWheel`), ignoring non-finite inputs.
- `packages/sim/src/player/system.ts`: exported internal `getPlayerGround(world, ring)` returning the attached custom `Ground` if set or the ring's cached `defaultGroundForRing(ring)`.
- `packages/sim/src/worker.ts`:
  - Added `'setFlySpeed'` and `'debugHop'` to `IN_TYPES`.
  - Wired `setFlySpeed` directly to `setFlySpeed(run.world.fly, m.speedLog10)`.
  - Wired `debugHop` via `applyDebugHop(run, m)` against the authoritative live `world.view.pos` while preserving `[world.view.yaw, world.view.pitch]`, clearing stale immersion state via `dryWaterState(getWaterState(world))`, ignoring non-finite offsets/altitudes, delegating `'ground'` to `placePlayer(world, getPlayerGround(world, ring), { ts0, s, u, h: 0 }, look)` (safe dry walk landing or fly fallback over water), delegating `'offset'` / `'altitude'` to `setMode('fly')` + `teleport(...)` (wrapping `s` via `wrapPos` with full per-tile precision and zero interpolation streak), and immediately publishing both `writeViewSnapshot(run)` and `sendView(world)`.
- `apps/web/src/flags/ui-onboarding-and-privacy.ts`: replaced the `#327` workaround (`FLY_*` mirror constants, `tryCommitPendingSpeed`, `scheduleSpeedPoll`, `lastCommittedUp`, `currentPose`, `pendingTeleport`, `hopSeq`, `computeFlyHopPos`, and the lazy `@arcward/sim` import for ground hops) with direct `{ type: 'setFlySpeed', speedLog10 }` and `{ type: 'debugHop', ...toDebugHop(kind) }` sends to `app.sim`. Kept `apps/web/src/app.ts` untouched to stay disjoint from open PR #429 (`#342`).
- `packages/sim/src/worker.test.ts` & `apps/web/src/flags/ui-onboarding-and-privacy.browser.test.ts`: added unit tests covering `setFlySpeed` clamping/non-finite guard and all `debugHop` variants (wrapping across `s = 0`, preserving look, clearing stale `swim` water state, non-finite guards, immediate `view` push, dry ground walk landing, and submerged fly fallback), and replaced the workaround browser assertions with direct `setFlySpeed` / `debugHop` protocol emission assertions.

## Verification
- `pnpm --filter @arcward/sim lint`, `typecheck`, and `vitest run`: PASS
- `pnpm --filter @arcward/web lint`, `typecheck`, and `build`: PASS
- `node tools/check/src/cli.ts`: PASS
- Full browser suite (`ui-onboarding-and-privacy.browser.test.ts` isolated + copy fallback) verified on GitHub Actions CI `check` (keeping the Mac GPU lock free for rendering tasks).
