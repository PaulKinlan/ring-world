# 2026-12-14 — `perf(sim)`: stationary grounded support cache (`#6088`)

- **Issue:** Closes #6088 (see #5376)
- **PR:** #6094 (`antigravity/perf-6088-stationary-ground-cache`)
- **Scope:** Strictly `packages/sim/src/player/**` and this log file (zero `packages/core`, zero `pnpm-lock.yaml`, zero sibling-package edits).

## Changes

- **`packages/sim/src/player/geom.ts` (`207` LOC) & `ring-ground.ts` (`49` LOC):**
  - Added `markImmutableGround` / `isImmutableGround` (`WeakMap` storing original `{ heightFn, sweepFn }` method references so monkey-patching `heightAt` or `sweepCapsule` immediately disables immutable fast-path trust, matching `flatGroundMeta`).
  - Registered `createFlatGround` and `defaultGroundForRing` instances cleanly on creation.
- **`packages/sim/src/player/support-cache.ts` (`399` LOC):**
  - Zero-allocation `WeakMap<CachedSupportCapsule, GroundedSupportEntry>` storing verified settled stationary probes keyed on `ground` reference + `heightAt`/`sweepCapsule` method identities, `circumferenceM`, `gravityG`, `spinRadiusM`, `spinOmegaRadS`, exact `(origin, localS, localU, localH)`, `onSteepSlope`, `groundNormal`, and world/water/environment revisions (`walkRecovery`, `customGround`, `spinMps`, `dtS`, `waterKind`, `waterMode`, `waterDepthM`, `waterSurfaceM`, relevant `flags` bitmask).
  - For any non-immutable custom/wrapped `Ground`, re-probes `ground.heightAt(foot)` before hitting so in-place ground height mutations invalidate on the very next tick.
  - Records support only after `sweepCapsule` returns walkable ground with unchanged settled pose (`postLocal === preLocal` and `rebaseCount` unchanged), guaranteeing 0-ULP bit-identical output vs uncached execution.
- **`packages/sim/src/player/capsule.ts` (`1480 <= 1519` LOC), `safety.ts` (`71` LOC), `walk-support.ts` (`81` LOC) & `system.ts` (`605 <= 627` LOC):**
  - `stepCapsule` delegates stationary grounded verification (`state.grounded && !jumpPressed && wishS === 0 && wishU === 0`) to `stepStationaryGrounded`, invalidating immediately on any move, jump, `stepCapsuleFlatBatch`, fall/steep loss, or `resetCapsule`.
  - `safety.ts` (`enforceWalkUnderTerrainSafety`) invalidates support cache on recovery and returns whether clamping adjusted the capsule.
  - `walk-support.ts` (`stepPlayerWalkWithSupportCache`) syncs runtime revisions (bypassing support caching whenever `walkRecovery !== null`), runs `stepCapsule`, and skips redundant `safety.ts` `heightAt` re-probes only on verified-safe immutable default terrain hits.
- **`packages/sim/src/player/ground-cache.test.ts` (`4` tests):**
  - Proves 0-ULP parity across 360-tick idle/walk/jump/idle sequences on real worldgen terrain, walkable 30 deg slope caching with zero horizontal drift, monkey-patch untrusting, in-place mutable `Ground` drops, `gravityG`/spin changes, `resetCapsule`, `dig`/`undo` (`?flags=digging`), `setPlayerGround`, rising `'sea'` water, `fly` mode toggle, `setSpin`, and ring switching.

## Benchmarks (`packages/sim/src/sim-tick.bench.ts --project "node (bench)" --run`)

### Before (`origin/main@0ada1c78c`)
- **`sim-tick:stationary` (25 systems, budget `2000 us`):**
  - Pure TS: `p50=726.77 us` (`36.34%`), `p95=793.96 us`, `max=1032.17 us` — **`player`: `505.08 us/tick` (`74.6%` share)**
  - WASM: `p50=632.60 us` (`31.63%`), `p95=692.41 us`, `max=1051.12 us` — **`player`: `543.26 us/tick` (`0.93x`)**

### After (Stage 1 off-GPU, `0` Chromium)
- **`sim-tick:stationary` (25 systems, budget `2000 us`):**
  - Pure TS: `p50=229.15 us` (`11.46%`), `p95=357.65 us`, `max=797.33 us` — **`player`: `11.07 us/tick` (`5.9%` share; `45.6x` faster `player`, `3.17x` faster total TS tick)**
  - WASM: `p50=113.00 us` (`5.65%`), `p95=156.01 us`, `max=1431.96 us` — **`player`: `9.40 us/tick` (`57.8x` faster `player`, `5.60x` faster total WASM tick)**

## Stage 1 Checks (`0` Chromium)

- `biome check packages/sim/src/player/`: `20` files, `0` fixes/warnings.
- `pnpm --filter @arcward/sim typecheck`: passed.
- `pnpm --filter @arcward/sim exec vitest run --project node`: `118 passed | 1 skipped (119)` files (`water/capture.test.ts` skipped by suite design), `905 passed | 1 skipped (906)` tests (including `src/player/ground-cache.test.ts` `4/4`).
- Full workspace `pnpm check --strict --browser=none` run next on pushed head before Draft Part-1 audit.
