# 2026-12-09 — Fix `#1671` (`render/post`: clamp bloom/exposure WGSL bounds, preserve `ExposureStage` reset on throw, partial-`targets` fallback, workbench WGSL UB)

- **Agent:** `antigravity gemini-4-neon` (`@waterfalls`)
- **Issue:** `#1671`
- **Branch:** `antigravity/fix-1671-post-wgsl-lifecycle`

## Changes
- `packages/render/src/post/bloom.wgsl`: Clamps `dstW`/`dstH` against `textureDimensions(dstTex)` (with `max(..., 0.0)` before `u32(...)`) across `csDownFirst`, `csDown`, and `csUp`, and guards `baseDims > 0` + clamps `textureLoad(baseTex, ...)` coords in `csUp`.
- `packages/render/src/post/exposure.wgsl`: Clamps `width`/`height` against `textureDimensions(sceneTex, 0)` (with `max(..., 0.0)` before `u32(...)`) and guards `stride = max(u32(max(params.sampling.z, 1.0)), 1u)` in `csHistogram`.
- `packages/render/src/post/exposure.ts`: Moves `this.#needsReset = false` in `ExposureStage.prepare()` *after* `writeBuffer` and `createBindGroup` succeed so a throw does not silently lose a pending ring-switch/teleport exposure reset.
- `packages/render/src/post/pass.ts`: Validates `Number.isFinite(targetOutW/H) && >= 1` before overriding `ctx.width`/`ctx.height` when `hasResolved` is true.
- `packages/render/src/post/workbench.ts`: Eliminates two inverted-edge `smoothstep(low >= high)` WGSL UBs (`smoothstep(-0.012, -0.04, elev)` -> `1.0 - smoothstep(-0.04, -0.012, elev)`, `smoothstep(-0.19, -0.26, elev)` -> `1.0 - smoothstep(-0.26, -0.19, elev)`) and guards three `pow(0, y)` sites (`haloWide`, `haloCore`, `glitter`).
- `packages/render/src/post/{bloom,exposure,pass}.test.ts`: Added unit regression tests for all WGSL bounds guards, partial-`targets` fallback, and `ExposureStage` reset preservation on throw.

## Verification
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `packages/render` `tsc --noEmit` & `biome check .`: PASS (`446` files, `0` issues)
- Node `src/post/`: **4/4 files, 41/41 tests PASS** (`274 ms`)
- Chromium WebGPU `src/post/pass.browser.test.ts`: **1/1 file, 5/5 tests PASS** (`2.72 s`, `0` WebGPU validation errors)
