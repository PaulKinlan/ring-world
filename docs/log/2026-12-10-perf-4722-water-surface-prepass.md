# perf(render): half-resolution soft-depth prepass.waterSurface (Refs #4722)

- **Author:** `[antigravity gemini-flash-next]` (`render-trees`)
- **Date:** 2026-12-10
- **Task:** `Refs #4722` (Retina `gpu.prepass` optimization, `>= 15%` pass target)
- **Scope:** Strictly inside `packages/render/src/{frame,prepass,water,reflections}/` + this log file. Zero `packages/core`, `apps/web`, `shadows/`, `terrain/`, `resolve/`, or `post/` edits.

## Why (`gpu.prepass` subtraction benchmark on Apple Silicon Metal 3, `origin/main` `f3149dcf0`)

After `#4730` (`#4737`) moved `preparePrepass` compute out of `gpu.prepass`, a 6-variant subtraction sweep + clock-bracketed paired re-check on `macbook-coastal-high` (`2880x1800 -> 2429x1518`, `high` tier, `isSoftwareAdapter: false`, `timestamps: true`, `errors: 0`) isolated the real cost inside `gpu.prepass`:

| Variant (`macbook-coastal-high`, `2429x1518`) | `gpu.prepass` p50 (ms) | `gpu.resolve` p50 (ms) | `gpu.terrain` p50 (ms) | Delta vs clock-matched base |
| --- | --- | --- | --- | --- |
| `base` (`RUN1`, `n=49`) | `1.162` | `0.777` | `2.898` | — |
| `-render-trees` (`RUN1`, `n=62`) | `1.148` | `0.777` | `2.915` | `-0.014 ms` (`-1.2%`) |
| `-overview-skirt` (`RUN1`, `n=65`) | `1.093` | `0.718` | `2.906` | `-0.057 ms` (`-5.0%` vs `base2` `1.150`) |
| `base1` (`CONFIRM`, `n=65`) | `1.162` | `0.718` | `2.990` | — |
| `-render-ground-cover` (`CONFIRM`, `n=66`) | `1.159` | `0.718` | `2.912` | `-0.003 ms` (`-0.3%`) |
| `-render-reflections-1` (`CONFIRM`, `n=66`) | `0.810` | `0.810` | `3.358` | `-0.352 ms` (`-30.3%` raw; `-38.2%` `resolve`-norm) |
| `-render-reflections-2` (`CONFIRM`, `n=67`) | `0.870` | `0.893` | `3.507` | `-0.299 ms` (`-25.6%` raw; `-39.6%` `resolve`-norm) |
| `-render-terrain` (`CONFIRM`, `n=69`) | `0.614` | `1.534` | absent | `-0.548 ms` (`-47.2%` raw; `-75.3%` `resolve`-norm) |
| `base2` (`CONFIRM`, `n=65`) | `1.169` | `0.724` | `2.935` | — |

Disabling `-render-reflections` causes `WaterPass` (`water/pass.ts`) to skip opening the second full-res TBDR render pass (`prepass.waterSurface`), saving **25.6–30.3% raw (~38–40% clock-normalized)** of `gpu.prepass` on Retina because `prepass.waterSurface` previously loaded `depth32float` (`14.7 MB`) and stored full-res `waterDepth` (`r32float`, `14.7 MB`) + `waterSurface` (`rgba8unorm`, `14.7 MB`) while executing `fsPrepass` at full `2429x1518` — even though `ReflectionsPass` (`SsrEngine`) already traces water SSR at quarter-res (`traceW = (w + 1) >> 1`, `traceH = (h + 1) >> 1` = `1215x759`) for `width >= 640`.

## Change

1. **`PrepassPass` (`packages/render/src/prepass/pass.ts`) & `frame/hifi-hooks.ts`:**
   - Added `WATER_PREPASS_HALF_RES_MIN_WIDTH = 640` matching SSR quarter-trace activation.
   - When `PrepassPass` is initialized on a real texture-creating `GPUDevice`, internal width `>= 640`, `depthView` is present, and all `waterSurface` drawers signal `prepassHalfResReady === true`, `PrepassPass` lazily allocates `prepass.halfWaterDepth` (`r32float`) and `prepass.halfWaterSurface` (`rgba8unorm`) at `renderTargetExtent(iw, 0.5) x renderTargetExtent(ih, 0.5)` (`1215x759` at `2429x1518`).
   - Encodes `prepass.waterSurface` using the depthless descriptor (`#waterClearDesc`, omitting `depth32float` load) with `applySharedColorViewport(waterPass, halfW, halfH)`, cutting TBDR memory traffic per frame from `44.1 MB` to `7.4 MB` (`-83%`) and fragment count by `4x`.
   - Below `640 px` (including `320x180` visual baselines) and on mock/incomplete harnesses, falls back cleanly to full-res `targets.views.waterDepth` / `waterSurface` and destroys half-res textures when dropping below `640 px` or on `destroy()`.
2. **`WaterPass` (`packages/render/src/water/{water.wgsl,pass.ts}`):**
   - Added `fsPrepassHalf` sharing `passesPrepassCoverageAndFar` and `shadePrepassWater` with `fsPrepass`, performing software 2x2 reversed-Z depth rejection (`in.pos.z <= min(min(d00, d10), min(d01, d11))`) against `@group(1) @binding(0) var sceneDepthTex: texture_depth_2d` before running `evaluatePrepassWaterNormal` ripple/swell fetches.
   - `fsPrepass` retains zero static `sceneDepthTex` usage and exact `init()` pipeline count (`5`).
   - Half-res pipelines compile asynchronously via `createRenderPipelineAsync` on the first eligible `preparePrepass`; until compiled, `prepassHalfResReady` stays `false` so `PrepassPass` renders full-res cleanly with zero validation errors.
3. **`ReflectionsPass` & `SsrEngine` (`packages/render/src/reflections/{pass.ts,ssr.ts,ssr.wgsl}`):**
   - Reads `ctx.waterSurfaceView`, `ctx.waterDepthView`, `ctx.waterSurfaceWidth`, and `ctx.waterSurfaceHeight` when `ctx.waterPrepassHalfRes === true`.
   - Encodes `waterHalf` in bit 1 of `sp.tile.z` and `rp.quarterTrace` within the existing `128`-byte `SsrParams` + `32`-byte `ResolveParams` (`160` B) uniforms.
   - `csClassifyTiles`, `traceQuarterWaterTexel`, and `csResolveQuarter` sample `(sceneSize + 1) >> 1` 1:1 with `waterSurface` / `waterDepth` and unproject `(waterPx + 0.5) / waterDims` for exact #349 water-plane depth reconstruction.

## Off-GPU Verification

- Added unit tests in `packages/render/src/prepass/pass.test.ts`, `packages/render/src/water/prepass.test.ts`, `packages/render/src/reflections/ssr.test.ts`, and `packages/render/src/reflections/pass.test.ts`.
- Added real-GPU WebGPU tests in `packages/render/src/water/pass.browser.test.ts` and `packages/render/src/reflections/pass.browser.test.ts` (pending `[gpu-lock]` run).
- `pnpm check --browser=none` (with `origin/main` `d1f7fc9af` merged in): `18/18` repo checks (`2.7 s`), `@arcward/render:lint` (`1136` files) / `typecheck` / `test:node` (`294/294` files, `2088/2088` tests), `@arcward/web:lint` (`969` files) / `typecheck` / `build` / `test:node` (`270/270` files, `1538/1538` tests) — clean committed SHA receipt recorded on PR.

## Real-GPU Verification (Apple Silicon Metal 3, Negative Performance Verdict)

**Verdict: Functional/WebGPU correctness PASS (`27/27`), Performance NEGATIVE — Recommend closing PR `#4761` without merging.**

### 1. Real Metal 3 Browser Suite (`b4c6c0939`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/water/pass.browser.test.ts src/reflections/pass.browser.test.ts src/frame/hifi.browser.test.ts src/frame/renderer.browser.test.ts src/frame/coalesce.browser.test.ts`:
  **`5/5` test files / `27/27` tests passed in `8.17 s`**, `0` WebGPU validation errors (including both new `640x360` half-res `fsPrepassHalf` + `SsrEngine` `waterHalf` WebGPU tests).

### 2. Metal 3 Benchmark & Slot-Isolation Diagnostic (`2880x1800 -> 2429x1518`, `--headless`, `errors: 0`)

#### `macbook-coastal-high` (`6s` default duration, `gpu.prepass` & isolated `prepass.waterSurface` `slot 1`)

| Run | Commit / Variant | `n` | `gpu.prepass` p50 (p95) | `gpu.reflections` p50 | `gpu.terrain` p50 | `gpu.resolve` p50 | `gpu.frame` p50 | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `A1` | `8f8210cf4` (`origin/main` full-res) | `156` | `1.437` (`1.519`) | `0.155` | `2.988` | `0.705` | `6.950` | Clock-locked baseline 1 |
| `B1` | `b4c6c0939` (`fsPrepassHalf` 0.5x) | `156` | `1.419` (`1.500`) | `0.127` | `2.984` | `0.703` | `6.861` | **`-2.1%` `gpu.prepass`** vs A avg (`1.450`), `-21.6%` `refl` |
| `A2` | `8f8210cf4` (`origin/main` full-res) | `156` | `1.463` (`1.826`) | `0.169` | `3.062` | `0.737` | `7.415` | Clock-locked baseline 2 |
| `D0` | `b4c6c0939` (`0` `sceneDepthTex` loads) | `141` | `1.432` (`1.572`) | `0.446` | `3.016` | `0.731` | `7.331` | Removing 4x depth loads changes `prepass` <1%, bloats `refl` |
| `S1` | `b4c6c0939` (2-line stub `fsPrepassHalf`) | `133` | `1.388` (`1.516`) | `0.409` | `3.119` | `0.756` | `7.380` | **Fragment shader is only `~0.031 ms` (`~5%`)** |
| `M0` | `b4c6c0939` (`waterSurface` pass skipped) | `156` | `0.836` (`0.988`) | `0.066` | `3.070` | `0.723` | `6.392` | `prepass.opaque` alone (`-0.614 ms` ceiling) |
| `E0` (`6s`) | `b4c6c0939` (empty 0.5x pass, `0` draws) | `155` | `1.505` (`2.303`) | `0.071` | `3.464` | `0.810` | `7.640` | Clear+store empty Pass 2 still adds pass overhead |
| `E0` (`4s`) | `b4c6c0939` (empty 0.5x pass, `0` draws) | `66` | `1.013` (`1.695`) | `0.068` | `3.162` | `0.773` | `6.733` | `dur=4` empty Pass 2 |
| `FULL_MAIN` (`slot 1`) | `8f8210cf4` (`prepass.waterSurface` alone) | `141` | `0.618` (`0.755`) | `0.176` | `3.168` | `0.765` | `6.461` | Isolated `slot 1` (`gpu.prepass` logged `slot 1` only) |
| `HALF_PREPASS` (`slot 1`) | `b4c6c0939` (`prepass.waterSurface` alone) | `153` | `0.565` (`0.678`) | `0.131` | `3.091` | `0.724` | `6.308` | `-0.053 ms` (`-8.6%` of `slot 1`) |
| `EMPTY_HALF` (`slot 1`) | `b4c6c0939` (`0` draws clear+store) | `136` | `0.320` (`0.555`) | `0.068` | `3.183` | `0.790` | `6.159` | **Empty `GPURenderPassEncoder` floor = `0.320 ms` (`52%`)** |

#### `macbook-great-bare-high` (`6s` default duration)

| Run | Commit / Variant | `n` | `gpu.prepass` p50 (p95) | `gpu.terrain` p50 | `gpu.water` p50 | `gpu.reflections` p50 | `gpu.resolve` p50 | `gpu.frame` p50 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `A1` | `8f8210cf4` (`origin/main`) | `208` | `1.310` (`2.403`) | `2.711` | `0.703` | `0.431` | `0.928` | `7.368` |
| `B1` | `b4c6c0939` (`fsPrepassHalf`) | `148` | `1.359` (`1.597`) | `2.946` | `0.816` | `0.414` | `1.159` | `8.033` |
| `A2` | `8f8210cf4` (`origin/main`) | `151` | `1.178` (`2.145`) | `2.168` | `0.651` | `0.448` | `0.848` | `6.564` |

### 3. Why Half-Res Depthless `prepass.waterSurface` Didn't Meet the `>= 15%` Target
1. **TBDR 2nd-Pass Floor (`0.320 ms` / `52%`):** Simply opening and clearing a second `GPURenderPassEncoder` (`prepass.waterSurface`) right after `prepass.opaque` on Apple Metal 3 costs **`0.320 ms`** (`EMPTY_HALF`, zero draw calls).
2. **Vertex & Mesh Tiling Dominance (`~0.24 ms` / `40%`) vs Fragment Work (`~0.03 ms` / `5–8%`):** Replacing `fsPrepassHalf` with a 2-line no-op stub shader (`S1`) only lowered `gpu.prepass` from `1.419 -> 1.388 ms` (`-0.031 ms`). `vsPrepass` (`computeWaterVert` + `64x64` near water tile meshes) + tiler cost dominates draw time regardless of viewport resolution, while removing hardware `depthReadOnly` Early-Z allowed occluded water behind coastal cliffs to execute `fsPrepassHalf`.
3. **Net ROI:** Saving `-0.031 ms` (`-2.1%`) on `gpu.prepass` and `-0.035 ms` on `gpu.reflections` (`-0.066 ms` combined) does not justify `+1,332/-126` lines of complexity across `frame/`, `prepass/`, `water/`, and `reflections/`. A future win in `prepass.waterSurface` must eliminate the second `GPURenderPassEncoder` entirely rather than halving its fragment resolution.
