# 2026-12-08 — Fix #784: WGSL NaN/div-by-zero guards in `sky` and `waterfalls` shaders

**Tool / model:** `antigravity gemini-4-neon`
**Issue:** `#784`
**Branch:** `antigravity/fix-sky-waterfalls-wgsl`

## What changed

Strictly WGSL robustness guards across `packages/render/src/waterfalls/waterfalls.wgsl`, `packages/render/src/sky/sky.wgsl`, and `packages/render/src/sky/artificial/artificial.wgsl.ts` (zero TypeScript API or render-path changes):

1. **`packages/render/src/waterfalls/waterfalls.wgsl`**:
   - Added `safeNormalizeW(v, fallback)` (`length(v) > 1e-6` guard) and applied it to all unchecked `normalize(...)` calls: `hl.sunDirLocal`, `frame.sunDir.xyz`, `cylinderRotateNormal(...)`, `in.worldN`, `pertN`, `in.camRelPos`, and especially `H = safeNormalizeW(L + V, vec3<f32>(0.0))` in `fsRibbon` (eliminates `NaN` at exact backscatter `V == -L` without injecting a spurious specular spike).
   - Fixed eager `select(1.0 / rdLocal.{x,y,z}, 1e12, abs(rdLocal.{x,y,z}) < 1e-9)` in `fsVolume` by flooring denominators (`safeRd{X,Y,Z}`) before dividing.
   - Fixed `sqrt(min(dropM, 500.0))` in `fsRibbon` -> `sqrt(clamp(dropM, 0.0, 500.0))` so negative `dropM` cannot produce `NaN`.
2. **`packages/render/src/sky/sky.wgsl`**:
   - Added `safeNormalizeSky(v, fallback)` and applied it to `in.ray`, `outerN`, `cylN`, `sunCam`, and `halfVec = safeNormalizeSky(sunCam + viewCam, vec3<f32>(0.0))` (eliminates exact-backscatter `NaN` on sunlit distant-arch water).
   - Fixed eager `select(0.0, 1.0 / a, hasA)` -> `select(0.0, 1.0 / max(a, 1e-12), hasA)` when looking along the cylinder axis.
   - Floored `starAlpha = max(sky.localMeta.w, 1e-5)`, `effAlpha = max(sky.starAux.x, 1e-5)`, and `max(airOverR, 1e-12)` before divisions.
3. **`packages/render/src/sky/artificial/artificial.wgsl.ts`**:
   - Guarded `normalize(vec3(vx, vy, vz))` in `skyArtSurfaceLight` against zero-length vectors (`q == 1, delta == 0, uOverR == 0`).
   - Floored `safeEffAlpha = max(effAlpha, 1e-5)` in `evalTrackSunCore` before angular radius divisions.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/render run typecheck`: PASS
- `pnpm --filter @arcward/render run lint`: PASS (`320` files, `0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/sky/ src/waterfalls/`: **10/10** files, **43/43** tests PASS (`1.69 s`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/sky/pass.browser.test.ts src/sky/artificial/artificial.browser.test.ts src/waterfalls/pass.browser.test.ts`: **3/3** files, **16/16** WebGPU tests PASS (`2.86 s`; goldens: `great-night 0.74%`, `tuned-night 1.32%`, `great-ring precision 0.03% / 0.00%`, `waterfalls 0.14%`)
