# perf(render): Metal 3 `shader-f16` & prepass participant optimizations (`Refs #736, #794`)

- **Date:** 2026-12-10
- **Author:** `[antigravity hydrogen-l-tf-high]` (`@light`)
- **Branch:** `antigravity/perf-736-prepass-metal3` (from `origin/main` @ `b87ab6c99`)
- **Scope:** Participant `prepass` shaders/passes (`#11000` widened Option A under `packages/render/src/{terrain,trees,groundcover,water,horizon-skirt}/` + this log; `0` edits to `frame/renderer.ts`, `worker.ts`, `resolve/`, `reflections/`, `sky-delighters/`, `packages/core/`, or `pnpm-lock.yaml`).

## Prepass Root-Cause Audit

- `packages/render/src/prepass/pass.ts` contains **0 WGSL shaders** and already enforces 4-phase TBDR HSR ordering, single-pass `hasPrepassWork` classification, zero per-frame allocations, and depthless dry-`waterSurface` clears (audited alongside `#4646`).
- On Apple Metal 3 (`great-noon-walk`, `1920x1080 high` on `3ed3b1388415`), `gpu.prepass` measured **`p50 = 1.628 ms`** (`p95 = 1.861 ms`, `p99 = 2.657 ms`, `max = 2.735 ms`), accounting for `19.7%` of the `8.271 ms` GPU frame vs. the `0.40 ms` hero budget.
- Downstream `normalRoughness` consumers only read `.rg` normals (`ambient`), depth + `.a` flags (`shadows/contact.wgsl`), or skip when `wetness <= 0.01` (`reflections/ssr.wgsl`, so dry terrain `1/255` and `2/255` always skip SSR). Thus all `gpu.prepass` ALU/register pressure lives inside the participant prepass fragment/vertex shaders.

## Changes

1. **Terrain (`packages/render/src/terrain/terrain-material.wgsl`, `packages/render/src/terrain/pass.ts`)**
   - Added binary16-safe `surfaceOctSignH`, `surfaceOctEncodeH`, `surfaceRotateToWorldH`, `terrainOctSignH`, and `terrainOctEncodeH` guarded with `1e-4` (above the `f16` subnormal floor `~6.1e-5`) under `sm_f`/`sm_v3` and `tf`/`tv3` (`f16` when `shader-f16` is active, `f32` fallback otherwise).
   - Converted `evaluateTerrainSurfacePrepassGrad`, `fsPrepassFar`, and `fsPrepass` (`dist2 >= 225*225` and `!surfacesOn` paths) normal/slope/tangent rotation and octahedral encoding to stay in `f16` without converting back to `f32`.
   - Removed duplicate `normalize()` prior to `evaluateTerrainSurfacePrepassGrad` (`surfaceSafeNormalize` already normalizes inside `evaluateTerrainSurfacePrepassGrad`, using `rawNormZ = inverseSqrt(1.0 + dot(slope, slope))`), while keeping `out.prevClip` in `f32` for `@invariant` depth/motion parity.

2. **Trees (`packages/render/src/trees/pass.ts`)**
   - Baked `pBias = vec2<f32>(0.5 + frame.jitter.x * 0.5, 0.5 - frame.jitter.y * 0.5)` into `out.prevUvNum.xy` inside both tree mesh and impostor `vsPrepass` vertex shaders, eliminating per-fragment jitter subtraction in motion output.
   - Added `octEncodeTreeMeshH` and `octEncodeTreeImpH` (`tf16`/`tvec3`, `tf16(1e-4)` guard) across `fsPrepassOpaque`, `fsPrepassFade`, and `TREE_IMP_PREPASS_WGSL` close-normal decode/rotate/normalize/octEncode paths.

3. **Groundcover & Rocks (`packages/render/src/groundcover/pass.ts`, `packages/render/src/groundcover/rock.wgsl`)**
   - Parameterized `buildGroundCoverPrepassShaderWgsl(useF16 = false)` and `buildGroundCoverRockPrepassShaderWgsl(useF16 = false)` (exporting `GROUNDCOVER_PREPASS_SHADER_{,F16_}WGSL` and `GROUNDCOVER_ROCK_PREPASS_SHADER_{,F16_}WGSL`) and wired `prepassPipeline` and `rockPrepassPipeline` into `buildDrawPipelines(useF16)` / `compileDrawPipelines()` with `f16 -> f32` fallback.
   - Converted `GC_PREPASS_WGSL` `fsPrepass` normal/octEncode and `rock.wgsl` `fsRockPrepass` (`rockOctEncodeH`) to `f16`, and replaced `prevClip` in `RockPrepassVOut` with vertex-baked `prevUvW: vec3<f32>`.

4. **Water (`packages/render/src/water/water.wgsl`)**
   - Added `octEncodeWater16(n: wvec3) -> wvec2` (`wf16(1e-4)` guard) and had `evaluatePrepassWaterNormal` feed `octEncodeWater16` directly.
   - Hoisted `if (farDistSq >= farEnd * farEnd) { discard; }` in `fsPrepass` before `sqrt(farDistSq)` to reject out-of-range fragments earlier without `sqrt`.

5. **Horizon Skirt (`packages/render/src/horizon-skirt/skirt.wgsl`)**
   - Baked `pBias` into `out.prevUvW.xy` in `vsPrepass`, removing per-fragment jitter subtraction in `fsPrepass`.

## Off-GPU Verification

- `pnpm exec biome check --write` on modified render subdirs: `Checked 106 files in 211ms. No fixes applied.`
- `pnpm --filter @arcward/render run typecheck`: PASS (`tsc --noEmit -p tsconfig.json`)
- `pnpm --filter @arcward/render exec vitest run --project node --repeats 5 src/terrain/pass-lifecycle.test.ts src/trees/lifecycle.test.ts src/groundcover/pass.test.ts src/water/prepass.test.ts src/horizon-skirt/pass.test.ts src/prepass/pass.test.ts`: `Test Files 6 passed (6), Tests 70 passed (70)` in `6.43s` (including new 180-normal binary16 vs `f32` `octDecode`/`octEncode` `< 1/255` parity test and WGSL guard tests).
- `pnpm --filter @arcward/render run test:node`: `Test Files 292 passed (292), Tests 2028 passed (2028)` in `6.11s`.
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden, ui-hygiene, content-manifest, test-hygiene, pr-quality-guards`).

## Metal 3 Paired Measurement & Full `pnpm check`

- Pending `[gpu-lock]` turn (will run paired Metal 3 benchmark against clean `origin/main` + full `pnpm check` before marking ready).
