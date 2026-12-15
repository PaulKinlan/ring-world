# 2026-12-15 Perf `#6336` — Preserve `world.ring` Reference on Identical `setRing`

**Author:** `[antigravity player-controller]`
**Issue:** `#6336` (`perf`, `found`, `size-S`)
**Branch:** `antigravity/perf-6336-sim-same-ring-preserve`

## Root Cause & Fix

On sector URL cold boots (e.g. `/r/.../ba-bil/...`), landing pose refinement sends a second `setRing` message over the sim channel with a structured-cloned identical `RingSpec`. Previously `packages/sim/src/worker.ts` passed the newly cloned `m.spec` straight to `setRing(targetRun.world, m.spec, ...)`, overwriting `world.ring` with a new object reference and triggering full per-ring teardown/rebuild (`sim.fauna.init`, tile caches, seasonal state, etc.) across every sim system tracking `rt.lastRing !== world.ring`.

1. **Structural Ring Equality (`packages/sim/src/core/ring-spec-eq.ts`, `74` LOC):**
   - Added `isSameRingSpec(prev, next)` combining `isSameRingForClock(prev, next)`, safe `ringKey(spec)` matching when valid, and bounded-depth (`<= 8`) recursive own-property comparison (`ownDefinedKeys` skipping `undefined` optional properties, handling arrays like `star.colorRGB` / `atmosphere.tintRGB` / `lightSources`, and rejecting malformed/non-finite `NaN` fields cleanly on partial or non-standard test specs).
2. **`setRing` Reference Preservation (`packages/sim/src/worker.ts`, `1196 <= 1198` LOC):**
   - In `channel.on('setRing', ...)`, reuses `prevRing` when `prevRing !== null && isSameRingSpec(prevRing, m.spec)` so `world.ring === prevRing` remains intact across all active sim systems while still re-anchoring `m.spawn`/`m.look`/`m.altM` via `setRing` + `placePlayerOnRing` + `sidekickBridge?.onRingChanged`, and still resetting cleanly whenever any ring field changes (`#264` included).
3. **Tests (`packages/sim/src/worker.test.ts`):**
   - Added end-to-end worker test verifying a structured-cloned identical `setRing` re-anchors `world.view.pos` / `yaw` / `pitch` without swapping `world.ring` or emitting a second `sim.fauna.init`, preserves `#264` artificial segment repairs across clone re-sends, and resets `world.ring` + `sim.fauna.init` whenever `seed`, `terrainVersion`, `ringClass`, `spinMps`, `widthM`, `atmosphere`, or `light` changes.
   - Added `isSameRingSpec` unit tests covering `undefined` optional keys, `star.colorRGB`, `cylinderPresets.islandThree` `lightSources`, partial specs, and invalid inputs.

## Verification

- `pnpm exec biome check --write packages/sim/src/core/ring-spec-eq.ts packages/sim/src/worker.ts packages/sim/src/worker.test.ts`: passed (`3` files, `0` errors).
- `pnpm --filter @arcward/sim typecheck`: passed.
- `pnpm --filter @arcward/sim exec vitest run --project node src/worker.test.ts`: `1` file / `23` tests passed.
- Exact-head Stage 1 `pnpm check --strict --browser=none` (`0` Chromium) and Stage 2 `[chromium-slot]` `pnpm check --strict` tracked on the Draft PR.
