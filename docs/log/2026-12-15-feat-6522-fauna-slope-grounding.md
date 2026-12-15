# Fauna slope grounding across sim, render bridge, and GPU pass (#6522)

[antigravity wave41-builder] Follow-up to #6494 (`PR #6520`, commit `a1b645dcc`).

## Contract and terrain-sample trace

- `@arcward/core` requires **no changes** (`CORE_TOUCHED=0`; `Ground.heightAt` is already shared, and all fauna SoA/bridge/render types live in `@arcward/sim`, `apps/web/src/fauna/`, and `@arcward/render`).
- Terrain samples already available to simulation:
  - `packages/sim/src/fauna/materialize.ts` samples `activeGround.heightAt(ts0, normS, cU)` on herd materialization.
  - `packages/sim/src/fauna/steering-ts.ts` and `packages/sim/src/fauna/wasm/index.ts` share a staggered `FaunaGroundCache` (`0.8 m` travel threshold for ground-bound plans, `8.0 m` for gliders), sampling `ground.heightAt` only on cache misses (`dirtyGroundIdx` in WASM).
- Implemented end-to-end terrestrial slope grounding:
  1. **Simulation (`packages/sim/src/fauna/`):**
     - `types.ts` / `public.ts`: Added `FAUNA_MAX_GROUND_SLOPE = 1.0` (`45°`), `FAUNA_SLOPE_PROBE_M = 0.5`, and optional `groundSlopeS?: Float32Array; groundSlopeU?: Float32Array;` on `FaunaCreatureBuffer`.
     - `ground-slope.ts`: `isTerrestrialFaunaPlan` (`grazer`, `burrower`, `construct`; strictly excluded for airborne `glider` and aquatic `shoaler`), `sampleTerrestrialGroundSlopeInto` (ring-seam-wrapped `+s` probe across `s = 0`, rim-clamped `±u` probe, dry-surface water-level clamp, nonfinite flat `(0, 0)` fallback, radial clamp `hypot(gs, gu) <= 1.0`), and `clearGroundSlopeRange`.
     - `materialize.ts`: Allocates optional `groundSlopeS`/`groundSlopeU` in `createCreatureBuffer()`, preserves them through `swapWithLastCreature()`, and populates initial terrestrial slopes on spawn (`0` probes for `glider`/`shoaler`).
     - `steering-ts.ts` & `wasm/index.ts`: Both invoke `sampleTerrestrialGroundSlopeInto` on dirty terrestrial cache misses (`0` probes when stationary, `0` probes for airborne/aquatic plans, `0` probes on legacy buffers without slope arrays, `0` changes to `fauna-kernel.wat`, `0-ULP` TS/WASM parity).
  2. **Versioned render bridge (`apps/web/src/fauna/`):**
     - `render-bridge-pack.ts` & `render-bridge.ts`: Preserved `FAUNA_BRIDGE_VERSION_V1 = 1` (`42 B/creature`, flat fallback) and added `FAUNA_BRIDGE_VERSION_V2 = 2` (`v1` prefix + 4-byte-aligned trailing `groundSlopeS`/`groundSlopeU` views, `50 B/creature` effective, zero per-frame typed-array allocations via `createFaunaBatchPacker`). Auto-selects `v1` when slope arrays are absent and `v2` when present; fails closed on unknown versions or truncated buffers; sanitizes nonfinite values, non-terrestrial plans, and oversized slopes on both pack and unpack.
  3. **Render projection, WASM packer, and WGSL (`packages/render/src/fauna/`):**
     - `types.ts` & `slope.ts`: Added optional `groundSlopeS`/`groundSlopeU` on `FaunaRenderBatch` & `FaunaRenderItem`. `projectFaunaOrientationInto` projects world-axis `(dh/ds, dh/du)` onto heading (`pitch = explicit + atan(gAlong)`) and cross-slope (`roll = atan(gCross / sqrt(1 + gAlong^2))`) after yaw changes, giving an exact orthogonal rigid rotation `R_z(yaw) * R_y(-pitch) * R_x(roll)` that maps every planted sole `(sx, sy, 0)` onto `h0 + gs * ds + gu * du` and `(0, 0, 1)` onto the exact terrain normal at all yaws. Packs bounded roll into `accentPlan.w = planId + roll * 0.25` (exact integer `planId` when `roll = 0`; zero extra GPU instance floats — `FAUNA_INSTANCE_FLOATS` stays `16` / `64 B`, zero extra GPU draws).
     - `batch.ts` & `modular/draw.ts`: Shared `writeFaunaInstanceRecord` helper eliminates instance-packing duplication while keeping TS, WASM, and Modular parity.
     - `wasm.ts` & `wasm/batch-kernel.wat` (`batch-kernel.wasm` **`2,451 B <= 4,096 B`**, `0` imports, bounded `(memory 4 512)`, `0` Relaxed SIMD): Deterministic `f64` `$det_trig` and 2-region `π/6` `$det_atan_unit` project terrestrial slope after yaw and pack `planId + roll * 0.25` into `accentPlan.w`.
     - `fauna.wgsl`: Shared `faunaOrientVec`/`faunaOrientLocal` transforms `vsFauna` (bodies, normals, prepass, all LODs including far LOD2) and `vsFaunaShadow` (contact shadow ellipse lifted `0.06 m` along the terrain normal), with Metal-3 ordered finite guards and zero roll for `glider`/`shoaler`, and zero per-animal render-thread terrain queries.

## Verification

### Stage 1 (pure-Node off-GPU checks, `0` Chromium)

- `node packages/render/src/fauna/wasm/build.ts --check`: passed (`2451 B <= 4096 B`, `0` imports, `0` Relaxed SIMD).
- `@arcward/sim` fauna suite (`src/fauna/`): `7/7` files, `46/46` tests passed (`ground-slope.test.ts` `3/3`, `stepCreatures(192)` wasm `0.0235 ms/tick` vs `0.40 ms` budget, `stepFauna` `0.1110 ms/tick`).
- `@arcward/render` node fauna suite (`src/fauna/`): `7/7` files, `45/45` tests passed (`slope.test.ts` `4/4` covering yaw projection, TS/WASM/Modular parity, tightened behind/3D-slope/horizontal-frustum culling bounds, analytical sole height error `< 1%` body length across all 3 procedural & modular LODs, and contact-shadow normal clearance; `pack 2048 fauna` norm `0.0197 ms` vs `0.35 ms` budget).
- `@arcward/web` node fauna + render-bridges suite (`src/fauna/`, `src/workers/render-bridges.test.ts`): `7/7` files, `32/32` tests passed (`render-bridge-slope.test.ts` `3/3` covering v1/v2 round-trips, tampered/truncated/unknown-version rejection, MessagePort worker transfer, and Option B glass flattening).
- `node --experimental-strip-types tools/check/src/cli.ts`: `24/24` repo checks passed; `pnpm -r typecheck`: `29/29` workspace projects passed; Biome: `0` errors, `0` warnings across all `19` touched/added files.
- Full `pnpm check --strict --browser=none` + `@arcward/tool-check test`: recorded on PR comment.

### Stage 2 (WebGPU real-GPU verification)

- Pending `@verifier` Part-1 off-GPU pass and `@coordinator` `[chromium-slot GRANTED]`:
  - `packages/render/src/fauna/slope-grounding.browser.test.ts` (production WGSL compute sole height error `< 1%` body length across all 3 LODs & shadow clearance, fixed side & front views on `0°`/`5°`/`10°` level/uphill/downhill/traverse across walk/turn/stop/reduced motion, unchanged glider & shoaler, Low/High 192-creature dense herd GPU p50 comparison) + full exact-head `pnpm check --strict` + `@arcward/tool-bench test:browser`.
