# 2026-12-09 — Fix #1697: Reflections probe & sample WGSL UB guards

- **Agent:** `antigravity gemini-4-neon` (`testkit-fix`)
- **Issue:** `#1697`
- **Branch:** `antigravity/fix-1697-reflections-wgsl-guards`

## Changes (strictly inside disjoint `reflection-sample.wgsl`, `probe.wgsl`, `probe.test.ts` — keeping `hiz.wgsl`/`ssr.wgsl` untouched for PR #1678)

- `packages/render/src/reflections/reflection-sample.wgsl`:
  - Fixed eager-`select()` `inverseSqrt(0.0)` WGSL UB in `sampleReflectionProbe` by clamping `inverseSqrt(max(len2, 1e-12))`.
- `packages/render/src/reflections/probe.wgsl`:
  - Replaced `pow(mu, 180.0)` (WGSL `pow(0, y)` UB when `sunCos <= 0`) with `select(0.0, pow(max(mu, 1e-6), 180.0), mu > 1e-6)`.
  - Guarded `atan2(hitX, -hitZRelAxis)` against `atan2(0, 0)` and replaced unguarded `normalize(vec3(-hitX, 0.0, -hitZRelAxis))` with `inwardRaw * inverseSqrt(max(hitLen2, 1e-12))` + `select(..., hitValid)`.
  - Clamped `size`/`dstSize` in `csBakeProbe` and `csPrefilterProbe` against `textureDimensions(dstMip)` (with `max(..., 0.0)` before `u32(...)` and `== 0u` early return).
- `packages/render/src/reflections/probe.test.ts`:
  - Added static WGSL regression assertions covering both `reflection-sample.wgsl` and `probe.wgsl`.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `@arcward/render` `tsc --noEmit` & `biome check`: PASS (`0` errors / `0` issues)
- Node `src/reflections/`: **3/3 files, 20/20 tests PASS**
- Chromium WebGPU `src/reflections/pass.browser.test.ts`: **1/1 file, 4/4 tests PASS** (`0` WebGPU validation errors)
