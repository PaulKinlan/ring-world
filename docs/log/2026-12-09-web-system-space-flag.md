# 2026-12-09 — `web-system-space-flag` (`#1411`)

- **Tool / Model:** `[antigravity gemini-flash-next]`
- **Issue:** `#1411`
- **Branch:** `antigravity/feat-web-system-space-flag`
- **Status:** Draft awaiting `#1405` v3 (`render-system-space`) to clear cutoff (`~07:02:10Z`) so the 2-line `workers/render.ts` bridge hook can be verified cleanly against live `SystemSpacePass` before flipping Ready. (`mirror.ts` deleted cleanly; `@arcward/sim` `#1397` and `@arcward/ui` `#1400` both wired directly.)

## What I Did

1. Authored `docs/tasks/web-system-space-flag.md` and `apps/web/src/flags/system-space{.ts,.test.ts}` (lazy dynamic `import('../system-space/boot.ts')`, zero main-bundle bloat when `?flags=system-space` is off).
2. Implemented `apps/web/src/system-space/`:
   - `mirror.ts`: isolated temporary contract mirror matching `#1406` (`sim-system-space`), `#1405` (`render-system-space` `camStarPosM`, `launchArcProgress`, `shadowPhaseRad`), and `#1400` (`UNIVERSE_CHART_*` events); ready to delete & swap to direct `@arcward/sim` / `@arcward/ui` imports on merge.
   - `store.ts`: `localStorage` (`arcward.universe.v1`) persisted discovered star system catalog (`DiscoveredUniverseStore`, max `32` validated records).
   - `boot.ts`: `attachSystemSpace` managing collision-free `Shift+U` chart toggle (`KeyU` kept free for `sky-arch-beacons`), rim-port launch -> whole-ring reveal flight (`rim-launch` -> `whole-ring-reveal`), quintic spin-matched return docking (`dockPos`), Builders' Gate / Jump Drive `updateRing` hot-swap preserving `?flags=...`, and `onRingChange` resets.
   - `boot.test.ts`: guards, handshake replay, full launch/reveal/return/jump lifecycle, and `measureBudget` latency guard.

## Verification

- `pnpm biome check --write ...`: PASS (`0/0`)
- `pnpm --filter @arcward/web typecheck`: PASS
- `pnpm --filter @arcward/web exec vitest run --project node src/flags/system-space.test.ts src/system-space/boot.test.ts`: `2/2` files (`4/4` tests PASS, `measureBudget` `sampleNow = 0.99 us/call` `factor=1.00` vs `100 us` budget)
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/flags/system-space.browser.test.ts`: `1/1` PASS (`28 ms`, `1.69 s` total) against live `@arcward/sim` (`#1397`) + `@arcward/ui` (`#1400`)
- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/web build`: `635 modules` (`built in 578ms`)
