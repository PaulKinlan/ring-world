# 2026-12-09 — Fix `#1790` (`@arcward/sim` player degenerate RingSpec, ring-detach reset, and float64 overflow guards)

- **Tool / Model:** `[antigravity gemini-4-neon]`
- **Issue:** `#1790`
- **Branch:** `antigravity/fix-1790-sim-player-guards`

## What changed

1. **`packages/sim/src/player/system.ts` (`isFullRingSpec`, `defaultGroundForRing`, `resetRuntimeOnRingDetach`, movement axis pre-scaling):**
   - Tightened `isFullRingSpec(ring)` to require finite positive `circumferenceM > 0` and `widthM > 0` and guarded `defaultGroundForRing()`'s fallback flat-ground circumference (`> 0 ? C : 64`), preventing `sharedRingContext()` `RangeError` crashes on degenerate `RingSpec`s.
   - Added `resetRuntimeOnRingDetach(world)` (O(1), zero-alloc on dormant worlds via `runtimes.get(world)`) called whenever `!ring || !isValidCircumference(ring.circumferenceM)`, clearing `lastRing`, `defaultGround`, `hasLastEye`, and capsule velocities/grounding across `ringA -> null -> ringA` transitions.
   - Pre-scaled horizontal wish axes by `1 / max(|fwd|, |side|)` when `axisMax > 1` and checked `Number.isFinite(len) && len > 0`, preserving exact movement direction while preventing `1e308` inputs from overflowing `Math.hypot` into `Infinity * 0 = NaN`.
2. **`packages/sim/src/player/place.ts` (`shiftPos`, `MAX_FINITE_SEARCH_RADIUS_M`, fallback flight `clearH`):**
   - Sanitized inputs and guarded float64 sum/normalisation overflow in `shiftPos()` so extreme `target.ts0` (`1e308`) or huge offsets never emit `NaN`.
   - Capped `maxSearchRadiusM` at `MAX_FINITE_SEARCH_RADIUS_M = 1e9` (or `circumferenceM * 0.5`) so extreme finite search radii (`1e308`) cannot spin 1,000+ concentric rings.
   - Guarded fallback flight `clearH` increments and `probe.pos.h + heightM` against float64 overflow.
3. **`packages/sim/src/player/capsule.ts` (`localToRingPos`, `ringPosToLocal`):**
   - Guarded float64 sum overflow ahead of `wrapPos()` (and post-wrap finiteness) in `localToRingPos()` and difference overflow in `ringPosToLocal()`.
4. **`packages/sim/src/player/system.test.ts` & `packages/sim/src/player/place.test.ts`:**
   - Added deterministic regression coverage for degenerate `RingSpec`s, dormant zero-alloc & ring-detach runtime resets, `1e308` movement direction preservation, `localToRingPos`/`ringPosToLocal` overflow safety, and bounded `1e308` `resolvePlacement` search/fallback probes.

## Verification

- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm --filter @arcward/sim typecheck`: **PASS**
- `pnpm --filter @arcward/sim exec biome check .`: **PASS** (`191` files, `0` issues)
- `pnpm --filter @arcward/sim exec vitest run --project node src/player/`: **PASS** (`3/3` files, `40/40` tests)
  - `player controller tick (hilly ground)`: `16.22 us` (budget `300 us`)
