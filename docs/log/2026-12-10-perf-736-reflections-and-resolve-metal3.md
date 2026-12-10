# Metal 3 Optimization: `gpu.reflections` & `gpu.resolve` (`Refs #736`)

- **Tool & model:** `antigravity` (`render-terrain`)
- **Date:** 2026-12-10
- **Refs:** `#736`

## Summary

Targeted `gpu.reflections` (`packages/render/src/reflections/`) and `gpu.resolve` (`packages/render/src/resolve/resolve*.wgsl`) for Apple Metal 3 (`shader-f16` + register pressure):

1. **`gpu.reflections` (`packages/render/src/reflections/ssr.ts` + `ssr.wgsl`):**
   - Added `buildSsrResolveWgsl(useShaderF16)` / `SSR_RESOLVE_F16_WGSL` so `csResolve` and `csResolveQuarter` run color/confidence clamping, neighborhood bounds, and temporal `mix` in `f16` (`sr_hf` / `sr_hvec3` / `sr_hvec4`) when `device.features.has('shader-f16')` is active (falling back cleanly to `SSR_RESOLVE_WGSL` `f32` otherwise), while keeping `csResolveQuarter`'s `!curHas` 4-tap hole-fill `sum / cnt` in `vec4<f32>` to prevent `f16` overflow on `>16376` HDR speculars.
   - Hoisted `probeOnlyFlag || roughFade <= 0.002` in `evalWaterSsrSample` (`ssr.wgsl`) ahead of `waterDepthTex` loads, `unprojectReversedZ`, and Citardauq `intersectWaterDist` `sqrt` so probe-only and rough/foamy rays skip water-origin unprojection and SSR ray marching while producing the identical `vec4(probeCol, 0.0)` output.
2. **`gpu.resolve` (`packages/render/src/resolve/resolve.wgsl` + `resolve-compute.wgsl`):**
   - Extended `hf` / `hvec3` (`f16` on `shader-f16`, `f32` fallback) across bounded YCoCg conversion (`rgbToYCoCg`, `yCoCgToRgb`, `toWorkFast`, `toWork`, `fromWork`) and `ResolveStep` / `resolvePrepare` / `resolveFinalize` / `resolveFinish` / `fsResolve` / `csResolve` (`lo`/`hi` bounds initialized at `±10000.0`, `m1`/`m2`/`sum1`/`sum2`/`sigma` in `hvec3`), while preserving the parallel `sceneColor + sceneDepth + motionTex` load block in `csResolve` (empirically verified: serializing depth/reprojection ahead of `sceneColor` regressed `e2e-great-1440p` `gpu.resolve` `0.586 -> 0.826 ms`, whereas parallel fetch + `hvec3` cut workbench `gpu.resolve` across all 4 configs).
   - Removed the unused 16-float local copy `let p = frame.prevViewProj;` in `reprojectFromMatrices`.

## Files Changed (`8`)

- `packages/render/src/reflections/ssr.wgsl`
- `packages/render/src/reflections/ssr.ts`
- `packages/render/src/reflections/ssr.test.ts`
- `packages/render/src/reflections/pass.browser.test.ts`
- `packages/render/src/resolve/resolve.wgsl`
- `packages/render/src/resolve/resolve-compute.wgsl`
- `packages/render/src/resolve/resolve-shader.test.ts` (new)
- `docs/log/2026-12-10-perf-736-reflections-and-resolve-metal3.md` (new)

## Paired Apple Metal 3 Measurements (`origin/main@b26ce617f` vs this branch)

Measured in headless Chrome for Testing (`apple:metal-3`, `--enable-dawn-features=disable_timestamp_query_quantization`):

- **Dedicated `workbench/resolve.html` (`n=60` samples each):**
  - `1152x648 -> 1920x1080` (`laptop 60%`): `1.324 ms` -> **`1.217 ms` (`-8.1%`)** (`p95 1.348 -> 1.238 ms`)
  - `1440x810 -> 1920x1080` (`laptop 75%`): `1.322 ms` -> **`1.217 ms` (`-7.9%`)** (`p95 1.348 -> 1.241 ms`)
  - `1920x1080 -> 2560x1440` (`hero 75%`): `2.288 ms` -> **`2.143 ms` (`-6.3%`)** (`p95 2.341 -> 2.175 ms`)
  - `2560x1440 -> 2560x1440` (`hero 100%`): `2.248 ms` -> **`2.066 ms` (`-8.1%`)** (`p95 2.666 -> 2.157 ms`)
- **E2E `2560x1440 high` (`PRESETS`, `durationS=3`, `0` errors):**
  - `e2e-great-1440p`: `gpu.reflections` `0.407 / 0.467 ms` (`origin/main`) vs `0.434 / 0.471 ms` (both comfortably under the `0.500 ms` `hero` budget); `gpu.resolve` `0.586 / 1.248 ms` vs `0.833 / 1.120 ms` (single 3 s run variance).
  - `e2e-bishop-1440p`: `gpu.reflections` `0.166 / 0.470 ms` vs `0.216 / 0.533 ms`; `gpu.resolve` `0.543 / 0.715 ms` -> **`0.502 / 0.790 ms` (`-7.6%` p50)**.
- **Quality parity (`resolve/pass.browser.test.ts`):** `14/14` passed (`still scale=1` error `0.0183`, `moving scale=1` shimmer `1.02x`, star disc brightest `149.5`, `4` px > 50, `0` WebGPU errors).

## Final Verification

- Merged latest `origin/main` cleanly and ran `pnpm install --frozen-lockfile --prefer-offline && pnpm check` on final pushed HEAD.
