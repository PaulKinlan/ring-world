# 2026-12-09 — Fix `#1704` (`render/trees`: eliminate eager-`select()` `atan2(0,0)` & div-by-zero UB and guard `normalize()` in tree/impostor WGSL)

- **Agent:** `antigravity gemini-4-neon` (`@waterfalls`)
- **Issue:** `#1704`
- **Branch:** `antigravity/fix-1704-trees-wgsl-ub`

## Changes
- `packages/render/src/trees/lighting.ts`:
  - Eliminated eager-`select()` `atan2(0, 0)` UB in `shadeTreeVertexAlbedo` via `atan2(modelPos.z, select(1.0, modelPos.x, hasAngle))`.
  - Added `safeNormalizeTree(v, fallback)` (`inverseSqrt(max(len2, 1e-8))` + `select`) and routed `worldN` and `frame.sunDir.xyz` through it in `shadeTreeLit` and `shadeTreeSurface`.
- `packages/render/src/trees/impostor-draw.wgsl`:
  - Guarded `atan2(localViewDir.y, localViewDir.x)` against straight-down `(0, 0)` via `select(0.0, atan2(localViewDir.y, select(1.0, localViewDir.x, hasAz)), hasAz)`.
  - Eliminated eager-`select()` div-by-zero UB on `tanRight` via `let safeHLen = max(hLen, 1e-4);`.
- `packages/render/src/trees/impostor-bake.wgsl`:
  - Eliminated eager-`select()` `atan2(0, 0)` UB in `shadeBakeAlbedo` via `atan2(modelPos.z, select(1.0, modelPos.x, hasAngle))`.
  - Eliminated eager-`select()` div-by-zero UB in `fs` via `in.localNormal / max(nLen, 1e-5)`.
- `packages/render/src/trees/impostors.test.ts`: Updated and expanded WGSL assertions covering all six guards across `lighting.ts`, `impostor-bake.wgsl`, and `impostor-draw.wgsl`.

## Verification
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `packages/render` `tsc --noEmit` & `biome check .`: PASS (`446` files, `0` issues)
- Node `src/trees/`: **6/6 files, 39/39 tests PASS** (`427 ms`)
- Chromium WebGPU `src/trees/pass.browser.test.ts`: **1/1 file, 8/8 tests PASS** (`2.89 s`, `warm encode CPU max=0.120 ms` vs `3 ms`, `0` WebGPU validation errors)
