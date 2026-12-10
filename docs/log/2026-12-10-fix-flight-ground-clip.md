# Fix: Prevent Flying Through the Ground (Free-Fly, Craft, Glider & Debug Hops)

- **Date:** 2026-12-10
- **Agent:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Branch:** `antigravity/fix-flight-ground-clip`

## Root Causes Found

1. **Free-Fly (`packages/sim/src/fly/fly.ts`, `packages/sim/src/fly/system.ts`) — zero terrain collision clamping:**
   - Pressing `F` (`flyToggle`, always available on bare `/`) enters `view.mode === 'fly'`, where both `flyStep` and `flyStepSmooth` (`?flags=traversal-feel`) previously added `(dS, dU, dH)` straight to `view.pos` with zero `ground.heightAt` checks.
   - Pitching downward, holding crouch (`C`), or flying into hills/cliffs immediately flew through the ground into the underground void.
   - At high speeds (`100 m/s`–`1,000 km/s`), endpoint-only clamping would still allow tunneling through intermediate hills/ridges, and near-ground flight near steep slopes or CDLOD facets needs sufficient margin above `NEAR_M = 0.05 m` (`packages/render/src/frame/camera.ts:12`) without popping the camera upward on `walk -> fly` transitions (`EYE_HEIGHT_M = 1.65 m`).
2. **Mounted Craft High-Speed Tunneling (`packages/sim/src/craft/step.ts`, `packages/sim/src/craft/wasm/live.ts`):**
   - Personal Ship (`250–900–2,000+ m/s`, `4–33+ m/tick`) subdivided steps only on ring curvature (`steps === 1` on normal rings) and checked terrain support only at the tick endpoint, letting high-speed low-altitude flight tunnel through narrow ridges between `pos0` and `pos1`.
3. **MV2 Glider Ascending Into Steep Hillsides (`packages/sim/src/thermals/glide.ts`):**
   - Both `hitGroundSweep` and `touchedSurface` were gated on `state.velH <= 0`, allowing a slowly climbing glider (`velH > 0`) flying horizontally into a steeply rising hillside to clip underground.
4. **Horizontal/Low `debugHop` Teleports Into Mountains (`packages/sim/src/worker.ts`):**
   - `debugHop` `'offset'` (e.g. Mode panel `+10 km` / `+500 km` hops) and `'altitude'` teleported directly without checking destination terrain height, burying the camera underground whenever destination terrain exceeded `cur.h`.

## Changes Made

- **`packages/sim/src/fly/fly.ts`, `packages/sim/src/fly/public.ts`, `packages/sim/src/fly/system.ts`:**
  - Exported `FLY_GROUND_CLEARANCE_M = 1.5` (`<= EYE_HEIGHT_M = 1.65 m` for zero-pop `walk -> fly` transitions), `FLY_SLOPE_HALO_RADIUS_M = 0.5`, `FLY_SLOPE_HALO_CLEARANCE_M = 1.0`, and zero-allocation `sampleFlyFloorH(...)`.
  - Added swept anti-tunneling terrain clamping (`clampFlyStepToGround`, up to 16 wrap-safe probes along `start -> end` at 2 m target spacing) + 4-point slope halo probing within 40 m of terrain so a downward-pitched camera frustum near-plane never clips steep slopes or cliff faces.
  - Wired `getPlayerGround(world, ring)` (which automatically includes `groundFor(ring)` and live digging volume edits) into both `flyStep` and `flyStepSmooth`; clamped negative `velH` on floor contact in `flyStepSmooth` so diving slides smoothly along terrain without jittering, trapping, or fighting coast/climb input, while keeping water surface unclamped so underwater seabed exploration and `fly mode ignores water` remain intact.
- **`packages/sim/src/player/system.ts`:**
  - Cached fallback flat `Ground` instances in `worldgenGroundCache` (`WeakMap<RingSpec, Ground>`) so `getPlayerGround(world, ring)` stays zero-allocation for both full and partial `RingSpec` fixtures.
- **`packages/sim/src/craft/step.ts`, `packages/sim/src/craft/wasm/live.ts`:**
  - Added swept anti-tunneling support sampling along fast horizontal craft steps (`> 2 m`, up to 8 probes) in `stepCraftTs`, with matching collision detection bailout in `runCraftLiveStepWasm` preserving bit-exact TS/WASM parity.
- **`packages/sim/src/thermals/glide.ts`:**
  - Clamped ascending glider output `state.pos.h = Math.max(nextPos.h, groundH)` so climbing into a rising hillside never clips underground.
- **`packages/sim/src/worker.ts`:**
  - Clamped `debugHop` `'offset'` and `'altitude'` targets against `sampleFlyFloorH(getPlayerGround(world, ring), target, ring.circumferenceM, target.h)`.
- **Regression Tests:**
  - `packages/sim/src/fly/fly.test.ts`: steep dives/crouch sliding & immediate climb-off (standard + `traversal-feel`), high-speed `1,000 m/s` ridge anti-tunneling & `s = 0` seam ridge clearing, 45° zero-pop vs 75° cliff slope-halo near-plane clearance, submerged seabed clamping, and throwing `heightAt` resilience.
  - `packages/sim/src/craft/step.test.ts`: `900 m/s` personal ship narrow-ridge anti-tunneling (WASM & TS parity).
  - `packages/sim/src/thermals/thermals.test.ts`: ascending glider (`velH > 0`) against steep rising hillside.
  - `packages/sim/src/worker.test.ts`: `+10 km` `debugHop` `'offset'` and low `'altitude'` clamping over a 400 m mountain.

## Verification

- `pnpm check` (full local check with latest `origin/main` merged in):
  - **Repo checks:** `17/17 PASS`
  - **Typecheck & lint (`@arcward/sim`, `@arcward/web`, `@arcward/collector`):** `6/6 PASS`
  - **`@arcward/sim` (Node + Chromium browser):** `76` passed (`1` skipped), `597` tests passed (`1` skipped)
    - `sim tick (clock + fly)`: `2.32 µs` (budget `500 µs`)
    - `stepCraft`: `flycycle = 0.71 µs`, `ship = 0.54 µs` (budget `100 µs`)
  - **`@arcward/web` (Node):** `238/238` files, `1,394/1,394` tests PASS
  - **`@arcward/collector` (Node + `workerd`/D1):** `34/34` files, `278/278` tests PASS
  - Total: `348` test files, `2,269` tests PASS.
