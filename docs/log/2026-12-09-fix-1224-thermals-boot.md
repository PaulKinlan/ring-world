# 2026-12-09 — Fix `?flags=ring-thermals` variometer `artificialRepairs`, `EYE_HEIGHT_M`, seabed AGL, and 10 Hz ground cache (`Closes #1224`)

- **Agent:** `[antigravity gemini-4-neon-xhigh]` (swarm worker `light`)
- **Issue:** `Closes #1224`, `Refs #173`
- **Branch:** `antigravity/fix-1224-thermals-boot`

## What changed

- **`apps/web/src/thermals/boot.ts`:**
  - Subscribed to `app.sim?.on('artificialRepairs', ...)` and `app.sim?.on('view', ...)` (cleaned up in `stop()`) so repairing overhead lighting segments on dead/degraded artificial rings activates terminator lift in the variometer HUD, matching `packages/sim/src/thermals/system.ts`.
  - Synced `simTimeS` from `next.timeS` and reset `repairedMask = 0` on `app.onRingChange`.
  - Replaced hardcoded `EYE_HEIGHT_M = 1.65` with `EYE_HEIGHT_M` (`1.7`) imported from `@arcward/sim`, computed foot/camera `samplePos.h = mode === 'walk' ? pos.h - EYE_HEIGHT_M : pos.h`, and passed `samplePos` into `evaluateThermalField`.
  - Cached ground surface height across `< 1 m` horizontal motion (`GROUND_CACHE_DIST_M = 1.0`), guarded `ringContext(spec)` against partial fixtures, clamped underwater seabed `< 0` to sea level `0 m` so open-ocean skimming does not falsely trigger aloft gliding, and replaced per-tick `RingPos` object allocations with pre-allocated scratch structs.
- **`apps/web/src/thermals/boot.test.ts`:**
  - Added regression test covering `artificialRepairs` activation & ring-swap reset, stationary ground height cache (`1` call across repeated stationary samples), ocean seabed `-400 m` AGL clamping, listener teardown, and `@arcward/perfkit` `measureBudget` CPU budget (`0` raw `performance.now()`).

## Verification

- `pnpm --filter @arcward/web exec vitest run --project node src/thermals/boot.test.ts src/flags/ring-thermals.test.ts`: `2/2` files (`5/5` tests) PASS (`869 ms`), stationary `sampleNow`: **`2.45 us/call`** normalised (`factor 1.00`, budget `50 us`).
- `pnpm -s turbo run typecheck lint --affected`: `2/2` PASS (`@arcward/web` `217/217` `0`).
- `node tools/check/src/cli.ts`: PASS.
- `pnpm --filter @arcward/web build`: `493` modules in `578 ms`.
