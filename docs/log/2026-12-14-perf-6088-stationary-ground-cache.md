# 2026-12-14 — `perf(sim)`: stationary grounded support cache (`#6088`)

- **Issue:** Closes #6088 (see #5376)
- **PR:** #6094 (`antigravity/perf-6088-stationary-ground-cache`)
- **Scope:** Strictly `packages/sim/src/player/**` and this log file (zero `packages/core`, zero `pnpm-lock.yaml`, zero sibling-package edits).

## Changes

- **`packages/sim/src/player/geom.ts` & `ring-ground.ts`:**
  - Added `markImmutableGround` / `isImmutableGround` (`WeakMap` storing original `{ heightFn, sweepFn }` method references so monkey-patching `heightAt` or `sweepCapsule` immediately disables immutable fast-path trust, matching `flatGroundMeta`).
  - Marked `createFlatGround` and `defaultGroundForRing` instances as immutable once created.
- **`packages/sim/src/player/support-cache.ts`:**
  - Zero-allocation `WeakMap<CachedSupportCapsule, GroundedSupportEntry>` cache storing verified settled stationary probes keyed on `ground` reference + `heightAt`/`sweepCapsule` method identities, `circumferenceM`, `gravityG`, `spinRadiusM`, `spinOmegaRadS`, exact `(origin, localS, localU, localH)`, `onSteepSlope`, and `groundNormal`.
  - For any non-immutable custom/wrapped `Ground`, re-probes `ground.heightAt(foot)` before hitting so in-place ground height mutations invalidate on the very next tick.
  - Populates only after `sweepCapsule` returns walkable ground with unchanged settled pose (`postLocal === preLocal` and `rebaseCount` unchanged), guaranteeing 0-ULP bit-identical output vs uncached execution.
- **`packages/sim/src/player/capsule.ts`, `safety.ts` & `system.ts`:**
  - `stepCapsule` checks stationary support cache before calling `ground.sweepCapsule(...)` when `state.grounded && !jumpPressed && wishS === 0 && wishU === 0` and invalidates immediately on any move, jump, `stepCapsuleFlatBatch`, fall/steep loss, or `resetCapsule`.
  - `safety.ts` (`enforceWalkUnderTerrainSafety`) invalidates cache on recovery and returns `boolean` recovery status.
  - `system.ts` tracks runtime revisions (`walkRecovery`, `customGround`, `ground`, `gravityG`, `omegaRadS`, `radiusM`, `spinMps`, `dtS`, `waterKind`, `waterMode`, `waterDepthM`, `waterSurfaceM`, relevant `flags` bitmask), bypasses support caching whenever `walkRecovery !== null` (active carved digging volume), invalidates immediately on any environment/teleport/mode/ring/pause transition, and skips redundant `safety.ts` `heightAt` re-probes only on immutable default terrain hits whose previous tick already cleared safety.
- **`packages/sim/src/player/ground-cache.test.ts`:**
  - 4/4 tests verifying 0-ULP parity across 360-tick idle/walk/jump/idle sequences on real worldgen terrain, walkable 30 deg slope caching with zero horizontal drift, monkey-patch untrusting, in-place mutable `Ground` drops, `gravityG`/spin changes, `resetCapsule`, `dig`/`undo` (`?flags=digging`), `setPlayerGround`, rising `'sea'` water, `fly` mode toggle, `setSpin`, and ring switching.

## Benchmarks (`packages/sim/src/sim-tick.bench.ts --project "node (bench)" --run`)

### Before (`origin/main@0ada1c78c`)
- **`sim-tick:stationary` (25 systems, budget `2000 us`):**
  - Pure TS: `p50=726.77 us` (`36.34%`), `p95=793.96 us`, `max=1032.17 us` — **`player`: `505.08 us/tick` (`74.6%` share)**
  - WASM: `p50=632.60 us` (`31.63%`), `p95=692.41 us`, `max=1051.12 us` — **`player`: `543.26 us/tick` (`0.93x`)**

### After (Stage 1 off-GPU, `0` Chromium)
- **`sim-tick:stationary` (25 systems, budget `2000 us`):**
  - Pure TS: `p50=219.31 us` (`10.97%`), `p95=267.89 us`, `max=483.75 us` — **`player`: `14.26 us/tick` (`6.3%` share; `35.4x` faster `player`, `3.31x` faster total TS tick)**
  - WASM: `p50=113.25 us` (`5.66%`), `p95=157.21 us`, `max=242.29 us` — **`player`: `9.03 us/tick` (`60.2x` faster `player`, `5.59x` faster total WASM tick)**

## Stage 1 Checks (`0` Chromium)

- `biome check packages/sim/src/player/`: `19` files, `0` fixes/warnings.
- `pnpm --filter @arcward/sim typecheck`: passed.
- `pnpm --filter @arcward/sim exec vitest run --project node`: `118 passed | 1 skipped (119)` files (`water/capture.test.ts` skipped by test suite config), `905 passed | 1 skipped (906)` tests (including `src/player/ground-cache.test.ts` `4/4`).
- Full workspace `pnpm check --strict --browser=none` run next on pushed head before Draft Part-1 audit.
