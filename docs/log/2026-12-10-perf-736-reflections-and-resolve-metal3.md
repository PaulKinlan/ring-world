# Metal 3 Optimization: `gpu.reflections` & `gpu.resolve` (`Refs #736`)

- **Tool & model:** `antigravity` (`render-terrain`)
- **Date:** 2026-12-10
- **Refs:** `#736`

## Summary

Targeted two top Apple Metal 3 frame bottlenecks identified in `docs/log/2026-12-09-perf-2280-metal3-gpu-scoreboard-v3.md` (`gpu.reflections` `0.538-0.555 ms` vs `0.500 ms` hero budget; `gpu.resolve` `0.565 ms` hero / `0.431 ms` laptop) across `packages/render/src/reflections/` and `packages/render/src/resolve/resolve*.wgsl`:

1. **`gpu.reflections` (`packages/render/src/reflections/ssr.ts` + `ssr.wgsl`):**
   - Added `buildSsrResolveWgsl(useShaderF16)` / `SSR_RESOLVE_F16_WGSL` so `csResolve` and `csResolveQuarter` run color/confidence clamping, neighborhood bounds, and temporal `mix` in `f16` (`sr_hf` / `sr_hvec3` / `sr_hvec4`) when `device.features.has('shader-f16')` is active (falling back cleanly to `SSR_RESOLVE_WGSL` `f32` otherwise), while keeping `csResolveQuarter`'s `!curHas` 4-tap hole-fill `sum / cnt` in `vec4<f32>` to prevent `f16` overflow on `>16376` HDR speculars.
   - Hoisted `probeOnlyFlag || roughFade <= 0.002` in `evalWaterSsrSample` (`ssr.wgsl`) ahead of `waterDepthTex` loads, `unprojectReversedZ`, and Citardauq `intersectWaterDist` `sqrt` so probe-only and rough/foamy rays skip water-origin unprojection and SSR ray marching while producing the identical `vec4(probeCol, 0.0)` output.
2. **`gpu.resolve` (`packages/render/src/resolve/resolve.wgsl` + `resolve-compute.wgsl`):**
   - Extended `hf` / `hvec3` (`f16` on `shader-f16`, `f32` fallback) across bounded YCoCg conversion (`rgbToYCoCg`, `yCoCgToRgb`, `toWorkFast`, `toWork`, `fromWork`) and `ResolveStep` / `resolvePrepare` / `resolveFinalize` / `resolveFinish` / `fsResolve` / `csResolve` (`lo`/`hi` bounds initialized at `±10000.0`, keeping variance `sum2`/`m2` in `vec3<f32>` so HDR bright regions suffer zero `f16` variance rounding drift).
   - Removed the 16-float local copy `let p = frame.prevViewProj;` in `reprojectFromMatrices` (unused `.z` column).
   - Reordered `csResolve` (`resolve-compute.wgsl`) to execute 5-tap `+` depth dilation, `motionTex` lookup, and `reprojectFromMatrices` before loading `sceneColor` neighborhood texels in two compact batches (`5` + `2`), eliminating 21 live `f32` color registers across depth/motion/reprojection.

## Files Changed (`8`)

- `packages/render/src/reflections/ssr.wgsl`
- `packages/render/src/reflections/ssr.ts`
- `packages/render/src/reflections/ssr.test.ts`
- `packages/render/src/reflections/pass.browser.test.ts`
- `packages/render/src/resolve/resolve.wgsl`
- `packages/render/src/resolve/resolve-compute.wgsl`
- `packages/render/src/resolve/resolve-shader.test.ts` (new)
- `docs/log/2026-12-10-perf-736-reflections-and-resolve-metal3.md` (new)

## Off-GPU Checks (on `1fa9c092d`)

- `pnpm exec biome check --vcs-enabled=false packages/render/src/reflections/ packages/render/src/resolve/resolve-shader.test.ts`: passed (`0` errors).
- `pnpm --filter @arcward/render run typecheck`: passed (`tsc --noEmit`).
- `pnpm --filter @arcward/render exec vitest run --project node src/reflections src/resolve`: `8/8` files, `93/93` tests passed (`1.29 s`).
- `node --experimental-strip-types tools/check/src/cli.ts`: `17/17` repo checks passed.

## Metal 3 GPU & `pnpm check`

- Pending `[gpu-lock]` FIFO turn: paired Apple Metal 3 `1440p` / `1080p` measurements (`origin/main` vs this branch) and full `pnpm install --frozen-lockfile --prefer-offline && pnpm check`.
