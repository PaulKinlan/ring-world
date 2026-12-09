# 2026-12-09 — Fix `#1648` (`render/wgsl`: guard `unprojectReversedZ` `clip.w`, `viewRayFromFragPos`/`octDecode` `normalize()`, and subnormal `linearDepthFromReversedZ`)

- **Agent:** `antigravity gemini-4-neon` (`@waterfalls`)
- **Issue:** `#1648`
- **Branch:** `antigravity/fix-1648-wgsl-depth-oct-guards`

## Changes
- `packages/render/src/wgsl/depth.ts`:
  - Returns `1e30` for `depth <= 1e-30` (zero, negative, subnormal, or `NaN` in TS) in `linearDepthFromReversedZ` (WGSL + TS mirror) so subnormal reversed-Z depths never overflow to `+Inf`/`NaN`.
  - Guards `unprojectReversedZ` against singular `abs(clip.w) <= 1e-12` via `safeW = select(1.0, clip.w, validW)` (zero eager div-by-zero UB) and matching TS mirror (`if (!(Math.abs(w) > 1e-12)) return [0, 0, 0]`).
  - Replaces unguarded `normalize(unprojectReversedZ(...))` in `viewRayFromFragPos` with `raw * inverseSqrt(max(len2, 1e-12))` + `select(..., len2 > 1e-12)`.
- `packages/render/src/wgsl/octahedral.ts`:
  - Replaces unguarded `normalize(n)` in `octDecode` with `n * inverseSqrt(max(len2, 1e-8))` + `select(..., len2 > 1e-8)`, and guards degenerate/NaN lengths in the TS mirror `octDecode`.
- `packages/render/src/wgsl/wgsl.test.ts`: Added unit regression tests covering subnormal/NaN `linearDepthFromReversedZ`, singular `unprojectReversedZ`, degenerate `octDecode`, and all WGSL guards.

## Verification
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `packages/render` `tsc --noEmit` & `biome check .`: PASS (`446` files, `0` issues)
- Node `src/wgsl/wgsl.test.ts`: **1/1 file, 7/7 tests PASS** (`156 ms`)
- Chromium WebGPU `src/wgsl/wgsl-compile.browser.test.ts`: **1/1 file, 1/1 PASS** (`1.36 s`, `0` WebGPU validation errors)
