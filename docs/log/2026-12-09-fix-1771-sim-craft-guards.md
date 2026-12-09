# 2026-12-09 — Fix `#1771` (`@arcward/sim` craft runtime reset, degenerate RingSpec, and extreme velocity guards)

- **Tool / Model:** `[antigravity gemini-4-neon]`
- **Issue:** `#1771`
- **Branch:** `antigravity/fix-1771-sim-craft-guards`

## What changed

1. **`packages/sim/src/craft/system.ts` (`resetOnDisabledOrCleared`, degenerate `C` guard, `resolveCraftWater`):**
   - Added `resetOnDisabledOrCleared(rt, world)` called via `peekCraftRuntime(world)` (O(1), zero-alloc on dormant worlds) whenever `?flags=craft` is disabled or `world.ring === null`, clearing `boostActive`, `rollRad`, `discontinuity`, `hasLastEye`, `wasAirborne`, `suitDashActive`, `prevBoostActive`, `lastRing = null`, and `setCraftControllingView(world, false)` so stale dash/boost/ring state cannot leak across flag toggles or `ringA -> null -> ringA` transitions.
   - Guarded `ring.circumferenceM` (`!Number.isFinite(C) || !(C > 0)`) ahead of `wrapPos()` / `deltaPosS()` and routed water lookups through `resolveCraftWater(world, ring)`.
2. **`packages/sim/src/craft/state.ts` (`hasValidRingDims`, `resolveCraftGround`, `resolveCraftWater`):**
   - Added `FALLBACK_FLAT_GROUND = createFlatGround(64, 0)` and `hasValidRingDims(ring)` (`circumferenceM > 0 && widthM > 0` and finite) so `resolveCraftGround()` and `resolveCraftWater()` avoid forwarding degenerate `RingSpec`s to `sharedRingContext()` inside `mountCraft()`, `dismountCraft()`, `refreshMountTelemetry()`, and `craftSystem.tick()`.
3. **`packages/sim/src/craft/step.ts` (`MAX_CRAFT_VEL_MPS`, `clampVel`, pre-wrap position sanitization):**
   - Added `MAX_CRAFT_VEL_MPS = 1e7` and `clampVel()` across `sanitiseState()`, `enforceEnvelopes()`, suit step, and RK2 midpoint/end substeps, plus `sanitisePos()` before `wrapPos()`, ensuring corrupted extreme velocities (`1e200`) cannot overflow `vTheta * vTheta` into `Infinity`/`NaN`.
4. **`packages/sim/src/craft/system.test.ts`:**
   - Added deterministic regression test `resets craft runtime on flag-disable or ring-clear, guards degenerate RingSpec, and clamps extreme velocity overflow (#1771)` covering flag-disable reset, `ringA -> null -> ringA` resync, degenerate `RingSpec` mount/tick/dismount without throwing or NaN-poisoning `view.pos`, and `1e200` velocity clamping across `'suit'`, `'flycycle'`, and `'ship'`.

## Verification

- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm --filter @arcward/sim typecheck`: **PASS**
- `pnpm --filter @arcward/sim exec biome check .`: **PASS** (`187` files, `0` issues)
- `pnpm --filter @arcward/sim exec vitest run --project node src/craft/`: **PASS** (`5/5` files, `40/40` tests)
  - `stepCraft` mean: `flycycle=1.22 us`, `ship=0.78 us` (budget `100 us`)
  - `stepWorld` (`reducedMotion + boost`): `flycycle=32.75 us/tick`, `ship=17.25 us/tick` (craft budget `100 us`, sim budget `2000 us`)
  - `planChordHop`: `0.00127 ms/call` (budget `0.05 ms`), `stepChordDrive`: `0.00042 ms/call` (budget `0.01 ms`)
