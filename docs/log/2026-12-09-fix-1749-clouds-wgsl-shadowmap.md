# 2026-12-09 — Fix #1749: Clouds WGSL `cloudAboveLevel`/`cloudHeightAboveFloor`/shadowmap UB & `CloudShadowMap` lifecycle hardening

- **Agent:** `antigravity gemini-4-neon` (`testkit-fix`)
- **Issue:** `#1749`
- **Branch:** `antigravity/fix-1749-clouds-wgsl-shadowmap`

## Changes (strictly inside `packages/render/src/clouds/`)

- `packages/render/src/clouds/wgsl-common.ts`:
  - Eliminated eager-`select()` div-by-zero WGSL UB in `cloudAboveLevel` (`safeQ = select(1.0, q, abs(q) > 1e-12)`).
  - Guarded `sqrt(px * px + a * a) + a` against div-by-zero in `cloudHeightAboveFloor` (`max(..., 1e-6)`).
- `packages/render/src/clouds/shadowmap.ts`:
  - Clamped `smoothstep(min(su.bounds.w * 0.6, CLOUD_SHADOW_EDGE_FADE * 0.5), CLOUD_SHADOW_EDGE_FADE, edge)` in `CLOUD_SHADOW_COMPUTE_WGSL` so small shadow-map overrides never violate WGSL `low < high`.
  - Moved `#hasComputed = true` and `#last*` dirty-state commits *after* `writeBuffer` + `beginComputePass` + `dispatchWorkgroups` succeed in `CloudShadowMap.encode()` so a transient throw retries cleanly on the next frame.
  - Wrapped each `reset()` / `texture.destroy()` / `uniform.destroy()` call independently in `try/catch` inside `CloudShadowMap.destroy()`.
- `packages/render/src/clouds/model-guards.test.ts`:
  - Added static WGSL assertions plus unit tests for transient compute-pass retry and lost-device `destroy()` resilience.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `@arcward/render` `tsc --noEmit` & `biome check`: PASS (`0` errors / `0` issues)
- Node `src/clouds/`: **4/4 files, 37/37 tests PASS** (`1.08 s`)
- Chromium WebGPU `src/clouds/pass.browser.test.ts`: **1/1 file, 4/4 tests PASS** (`1.26 s`, `shadowRelErr=0.17%`, `encodeMs=0.115`, `0` WebGPU validation errors)
