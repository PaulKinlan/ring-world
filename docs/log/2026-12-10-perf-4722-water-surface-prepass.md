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

## Real-GPU Verification (Pending `[gpu-lock]`)

- Run `packages/render/src/water/pass.browser.test.ts` and `packages/render/src/reflections/pass.browser.test.ts` on Apple Metal 3.
- Run paired 5x5 balanced ABAB Metal 3 benchmark on `macbook-coastal-high` (`2880x1800 -> 2429x1518`) plus `macbook-great-bare-high` / `great-noon-walk`.
- Run full `pnpm check` (Chromium/WebGPU browser tests) on final commit.
