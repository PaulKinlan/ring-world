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

### Stage 1 (pure-Node off-GPU checks, `71157741d`, `0` Chromium)

- `node packages/render/src/fauna/wasm/build.ts --check`: passed (`2451 B <= 4096 B`, `0` imports, `0` Relaxed SIMD).
- `@arcward/sim` fauna suite (`src/fauna/`): `7/7` files, `46/46` tests passed (`ground-slope.test.ts` `3/3`, `stepCreatures(192)` wasm `0.0222 ms/tick` vs `0.40 ms` budget, `stepFauna` `0.0957 ms/tick`).
- `@arcward/render` node fauna suite (`src/fauna/`): `7/7` files, `45/45` tests passed (`slope.test.ts` `4/4` covering yaw projection, TS/WASM/Modular parity, tightened behind/3D-slope/horizontal-frustum culling bounds, analytical sole height error `< 1%` body length across all 3 procedural & modular LODs, and contact-shadow normal clearance; `pack 2048 fauna` norm `0.0268 ms` vs `0.35 ms` budget).
- `@arcward/web` node fauna + render-bridges suite (`src/fauna/`, `src/workers/render-bridges.test.ts`): `7/7` files, `32/32` tests passed (`render-bridge-slope.test.ts` `3/3` covering v1/v2 round-trips, tampered/truncated/unknown-version rejection, MessagePort worker transfer, and Option B glass flattening).
- `pnpm check --strict --browser=none`: `pnpm check passed on 71157741d in 79 s` (`24/24` repo checks in `4.9 s`, `14/14` tasks incl. `@arcward/sim:test:node` `121+1s/122`, `@arcward/render:test:node` `339/339`, `@arcward/web:test:node` `475/475`, `@arcward/collector:test:node` `88/88`, `@arcward/web:build` + `bundle-budget: passed`); `pnpm --filter @arcward/tool-check test`: `31/31` files, `232/232` tests passed.

### Stage 2 (WebGPU real-GPU verification, `70fad5bd4` on `origin/main@5bf990c4c`, `apple · metal-3`)

- `packages/render/src/fauna/slope-grounding.browser.test.ts` (`3/3` tests, `363 ms`), `motion.browser.test.ts` (`1/1`, `27 ms`), `pass.browser.test.ts` (`5/5`, `380 ms`):
  - Production WGSL compute probe (`608` cases across `LOD0/1/2` procedural & modular meshes, `0°`/`5°`/`10°` level/uphill/downhill/traverse, walk/turn/stop/reduced motion): **`maxSoleErr = 0.0000% bodyLength` (`< 1%`)**, **`maxShadowClearanceErr = 0.000000 m`**.
  - Fixed side & front WebGPU views across `0°`/`5°`/`10°` level, uphill, downhill, and traverse (walk, turn, stop, reduced motion): terrestrial silhouettes and contact shadows track the tilted ground plane cleanly; airborne `glider` and aquatic `shoaler` frames match flat baseline with `0` pixel diff.
  - Dense 192-creature herd flat vs sloped GPU pass timing (`drawn = 192`, `calls = 17`, `0` extra draws, `0` validation errors):
    - Standalone: Low (`1920x1080`) flat `0.1485 ms` vs sloped `0.1168 ms`; High (`2560x1440`) flat `0.1351 ms` vs sloped `0.1175 ms`.
    - Inside full browser suite: Low flat `0.3317 ms` vs sloped `0.3298 ms`; High flat `0.0945 ms` vs sloped `0.0952 ms`.
- Full uncached `pnpm check --strict` (default `maxWorkersCap: 1`): **`pnpm check passed on 70fad5bd4 in 217 s`** (`repo checks` `24/24` in `4.3 s`, `14/14` Node/build tasks + `bundle-budget: passed`, `@arcward/render:test:browser` `186 passed | 1 skipped (187)`, `@arcward/sim:test:browser` `1/1`, `@arcward/web:test:browser` `145/145` + `22 passed | 1 skipped (23)`, `0` failures, `0` reruns).
- `Workers Builds: arcward`: `completed / success` (`152912149201` on identical non-doc tree `70fad5bd4`).
- `pnpm --filter @arcward/tool-bench test:browser` (`apple · metal-3`): **`17/17` passed in `21.83 s`** (`ref-first-light` `0.02%`, `ref-from-the-ridge` `1.24%`, `ref-high-day` `0.61%`, `ref-into-the-ground` `0.07%`, `ref-into-the-star` `0.17%`, `ref-long-dusk` `0.04%`, `ref-under-the-plate` `0.20%`).
