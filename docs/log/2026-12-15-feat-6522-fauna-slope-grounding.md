# Fauna slope grounding across sim, render bridge, and GPU pass (#6522)

[antigravity wave41-builder] Follow-up to #6494 (`PR #6520`, commit `a1b645dcc`).

## Contract and terrain-sample trace

- `@arcward/core` requires **no changes** (`Ground.heightAt` is already shared, and all fauna SoA/bridge types live in `@arcward/sim`, `apps/web/src/fauna/render-bridge.ts`, and `@arcward/render`).
- Terrain samples already available to simulation:
  - `packages/sim/src/fauna/materialize.ts` samples `activeGround.heightAt(ts0, normS, cU)` on herd materialization.
  - `packages/sim/src/fauna/steering-ts.ts` and `packages/sim/src/fauna/wasm/index.ts` share a staggered `FaunaGroundCache` (`0.8 m` travel threshold for ground-bound plans, `8.0 m` for gliders), sampling `ground.heightAt` only on cache misses (`dirtyGroundIdx` in WASM).
- Proposed bounded optional local gradient for terrestrial animals only (`grazer`, `burrower`, `construct`; strictly excluded for airborne `glider` and aquatic `shoaler`):
  - World-axis slope `(groundSlopeS, groundSlopeU) = (dh/ds, dh/du)` sampled in simulation on materialization and staggered `FaunaGroundCache` misses (`0.5 m` seam-wrapped `+s` and rim-clamped `±u` stencil, zero probes when stationary, zero probes for `glider`/`shoaler`, zero probes on legacy buffers without slope arrays).
  - Nonfinite samples (`NaN`, `±Infinity`) and water-clamped shoreline samples (`gH <= waterLevelM`) fall back cleanly to flat `(0, 0)`.
  - Total gradient magnitude radially bounded to `MAX_FAUNA_GROUND_SLOPE = 1.0` (`45°`, matching `MAX_WALKABLE_SLOPE_RAD`).
  - Versioned `MessagePort` bridge (`version: 1` = legacy `42 B/creature` flat fallback preserved; `version: 2` = `50 B/creature` 4-byte-aligned trailing `(groundSlopeS, groundSlopeU)` views, zero per-frame allocations).
  - Render packers (pure-TS `batch.ts`, `<= 4,096 B` zero-import `batch-kernel.wat`, and modular `modular/draw.ts`) project `(groundSlopeS, groundSlopeU)` onto each terrestrial animal's heading (`pitch = atan(gAlong)`) and cross-slope (`roll = atan(gCross / sqrt(1 + gAlong^2))`) axes after yaw changes, packing bounded `roll` into `accentPlan.w = planId + roll * 0.25` (exact `planId` when `roll = 0`; zero extra GPU instance floats, memory, or draws).
  - `fauna.wgsl` applies identical rigid `R_z(yaw) * R_y(-pitch) * R_x(roll)` transforms to both `vsFauna` (bodies, normals, prepass, all LODs) and `vsFaunaShadow` (contact shadow ellipse lifted `0.06 m` along terrain normal), keeping mesh and shadow aligned with zero per-animal render-thread terrain queries.

## Verification

- Stage 1 (pure-Node off-GPU checks): pending.
- Stage 2 (WebGPU fixed side/front views on 0/5/10 deg level/uphill/downhill/traverse across walk/turn/stop + all LOD sole height error < 1% body length + Low/High dense herd timings): pending.
