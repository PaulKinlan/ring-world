# Session Log — 2026-12-14: Optimize `resolve-compute.wgsl` (`#6148`)

- **Issue:** `#6148` (`perf(render/resolve): optimize resolve-compute.wgsl #2 GPU pass (0.93 ms High / 0.73-1.38 ms Low)`)
- **Branch:** `antigravity/perf-6148-resolve-compute-gpu`
- **Owned scope:** `packages/render/src/resolve/**` + `docs/log/2026-12-14-perf-6148-resolve-compute-gpu.md`

## Baseline (`origin/main@d7e8adff8`, Apple Metal 3)

From `pnpm --filter @arcward/tool-bench bench -- great-noon-walk macbook-coastal-high macbook-coastal-low --headless --duration 4`:
- `macbook-coastal-high` (`1440x900@2x`, internal `2160x1350 -> 2429x1518`, out `2880x1800`):
  - `gpu.resolve`: p50 `0.93 ms` / p95 `1.18 ms` (#2 GPU pass)
  - `gpu.frame`: p50 `6.52 ms` / p95 `8.52 ms` (`gpu.* sum`: `8.47 / 10.91 ms`)
- `macbook-coastal-low` (`1440x900@2x`, internal `2880x1800 -> 1367x854`, out `2160x1350`):
  - `gpu.resolve`: p50 `0.73 ms` / p95 `1.38 ms` (#2 GPU pass)
  - `gpu.frame`: p50 `5.64 ms` / p95 `7.58 ms` (`gpu.* sum`: `5.87 / 9.63 ms`)
- `great-noon-walk` (`high`, `1280x720`):
  - `gpu.resolve`: p50 `0.29 ms` / p95 `0.51 ms`
  - `gpu.frame`: p50 `5.31 ms` / p95 `6.63 ms`

## Stage 1 Changes Implemented

1. **`packages/render/src/resolve/resolve.wgsl`:**
   - Factored `rgbToYCoCg` (`13` -> `7` ops) and `yCoCgToRgb` (`5` -> `4` ops) across all working-space conversions (`6–9` calls/px).
   - Added `toWorkFastH(c: hvec3, ...)` executing `sane()` bounds clamping, max-component scaling, and YCoCg conversion in native 16-bit `hvec3` (`f16` on Metal 3) for `rgba16float` neighbor taps, history texels, and high-tier soft bilinear samples.
   - Simplified `fromWork` final output clamp (`min(t * scale, vec3<f32>(MAX_RADIANCE))` since `t` and `scale` are non-negative and finite), `trust = hf(min(weight, 1.0))`, and `sampleHistory` `tc12` (`w12 >= 1.0` requires no `max(..., 1e-5)`).
   - Vectorized `reprojectFromMatrices` row dot products into column-wise `vec3<f32>` linear combinations.
   - Ordered `if (R_LOW_QUALITY)` before `if (distPx < 0.01)` in `resolvePrepare` so low-tier pipelines eliminate the divergent still-pixel branch and `textureDimensions(historyTex)` metadata fetch, computed `flatCutoff` directly in `hf`, dropped `hist: hvec3` from `ResolveStep` (`3` fewer live registers), and replaced `resolveFinalize`'s multi-term blend with `step.result + (soft - centre) * (step.alpha - step.fromSample)`.
2. **`packages/render/src/resolve/resolve-compute.wgsl`:**
   - Guarded `textureDimensions(sceneColor)` and `1.0 / inSize` division behind `if (!(R_USE_SPEC && R_SCALE_ONE))` so `R_SCALE_ONE` pipelines constant-fold them away.
   - Stored neighbor `sceneColor` taps (`rawL`, `rawR`, `rawU`, `rawD`, `rawD0`, `rawD1`) directly in `hvec3` (`f16` on Metal 3) to halve live VGPR storage across `textureGather(sceneDepth)`, `motionTex`, and `reactiveTex` fetches before `toWorkFastH`.
   - Removed redundant `clamp(..., 0.0, 1.0)` on hardware `r8unorm` `reactiveTex` loads.
3. **`packages/render/src/resolve/resolve-seed.wgsl`:**
   - Simplified `seedSanitize` (`min(c, SEED_MAX_FP16)`) while preserving `SEED_MAX_FP16` / `bloomSeedOut` anchors for `rg11b10ufloat` specialization (`fromWork()` already guarantees finite `>= 0` outputs).
4. **`packages/render/src/resolve/pass.ts`:**
   - Skipped duplicate async `#csResolveFor` pipeline compilation when `csResolveSeed` is already queued/compiling on subgroups-capable devices (`awaitingSeed`).
5. **`packages/render/src/resolve/resolve-shader.test.ts`:**
   - Added structural checks for `R_SCALE_ONE` dimension guard, `toWorkFastH(rawL`, and `R_LOW_QUALITY` early bilinear ordering.

## Verification

- `pnpm --filter @arcward/render exec vitest run --project node src/resolve/`: `7/7` files, `67/67` tests passed.
- Stage 1 off-GPU `pnpm check --strict --browser=none`: verified (`0` Chromium launched).
- Stage 2 live Apple Metal 3 ABBA `macbook-coastal-high` + `macbook-coastal-low` + full `pnpm check --strict`: runs after `[chromium-slot]` grant.
