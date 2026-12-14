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

## Changes Implemented (Final)

1. **`packages/render/src/resolve/resolve.wgsl`:**
   - Factored `rgbToYCoCg` (`13` -> `7` ops) and `yCoCgToRgb` (`5` -> `4` ops) across all working-space conversions (`6–9` calls/px).
   - Simplified `fromWork` final output clamp (`min(t * scale, vec3<f32>(MAX_RADIANCE))` since `t` and `scale` are non-negative and finite), `trust = hf(min(weight, 1.0))`, and `sampleHistory` `tc12` (`w12 >= 1.0` requires no `max(..., 1e-5)`).
   - Vectorized `reprojectFromMatrices` row dot products into column-wise `vec3<f32>` linear combinations.
   - Ordered `if (R_LOW_QUALITY)` before `if (distPx < 0.01)` in `resolvePrepare` so low-tier pipelines eliminate the divergent still-pixel branch and `textureDimensions(historyTex)` metadata fetch, computed `flatCutoff` directly in `hf`, dropped `hist: hvec3` from `ResolveStep` (`3` fewer live registers), and replaced `resolveFinalize`'s multi-term blend with `step.result + (soft - centre) * (step.alpha - step.fromSample)`.
   - Note from live Metal 3 A/B check: tested `hvec3` (`f16`) wrapping on `rgba16float` `textureLoad` neighbor/history inputs (`toWorkFastH`), then reverted it after live Metal 3 profiling showed extra `f32<->f16` conversion instructions hurt `macbook-coastal-high` `gpu.resolve` p95 (`0.87 -> 1.59 ms` with `toWorkFastH` vs `0.99 ms` with direct `toWorkFast`).
2. **`packages/render/src/resolve/resolve-compute.wgsl`:**
   - Guarded `textureDimensions(sceneColor)` and `1.0 / inSize` division behind `if (!(R_USE_SPEC && R_SCALE_ONE))` so `R_SCALE_ONE` pipelines constant-fold them away.
   - Removed redundant `clamp(..., 0.0, 1.0)` on hardware `r8unorm` `reactiveTex` loads.
3. **`packages/render/src/resolve/resolve-seed.wgsl`:**
   - Simplified `seedSanitize` (`min(c, SEED_MAX_FP16)`) while preserving `SEED_MAX_FP16` / `bloomSeedOut` anchors for `rg11b10ufloat` specialization (`fromWork()` already guarantees finite `>= 0` outputs).
4. **`packages/render/src/resolve/pass.ts`:**
   - Skipped duplicate async `#csResolveFor` pipeline compilation when `csResolveSeed` is already queued/compiling on subgroups-capable devices (`awaitingSeed`).
5. **`packages/render/src/resolve/resolve-shader.test.ts`:**
   - Added structural checks for `R_SCALE_ONE` dimension guard, `toWorkFast(rawL`, and `R_LOW_QUALITY` early bilinear ordering.

## Live Apple Metal 3 ABBA Measurements (`--headless --duration 6`)

- **A — Baseline (`origin/main@e2c7fbc21`, includes `#6147` terrain improvements):**
  - `macbook-coastal-high` (`2429x1518 -> 2880x1800`): `gpu.resolve` p50/p95 `0.73 / 0.87 ms`, `gpu.frame` `5.50 / 6.01 ms`, `gpu.* sum` `7.33 / 8.67 ms`.
  - `macbook-coastal-low` (`1367x854 -> 2160x1350`): `gpu.resolve` p50/p95 `1.22 / 1.28 ms` (GPU low-power clock state; `gpu.terrain` `3.20 ms`), `gpu.frame` `6.97 / 8.33 ms`, `gpu.* sum` `8.30 / 10.38 ms`.
  - `great-noon-walk` (`1280x720`): `gpu.resolve` p50/p95 `0.27 / 0.52 ms`, `gpu.frame` `3.66 / 6.88 ms`.
- **B1 — Intermediate (with `toWorkFastH`, commit `59665364e`):**
  - `macbook-coastal-high`: `gpu.resolve` p50/p95 `0.74 / 1.59 ms`, `gpu.frame` `5.96 / 10.21 ms` (p95 regression from `f32<->f16` casts; reverted).
  - `macbook-coastal-low`: `gpu.resolve` p50/p95 `1.23 / 1.36 ms`, `gpu.frame` `6.89 / 8.20 ms`.
- **B2 — Final (without `toWorkFastH`):**
  - `macbook-coastal-high`: `gpu.resolve` p50/p95 `0.73 / 0.99 ms`, `gpu.frame` `5.73 / 6.45 ms`, `gpu.* sum` `7.28 / 9.53 ms`.
  - `macbook-coastal-low`: `gpu.resolve` p50/p95 `0.75 / 1.00 ms` (vs `1.22 / 1.28 ms` in A; `0.73 / 1.38 ms` in Round-2 baseline), `gpu.frame` `5.27 / 6.75 ms`, `gpu.* sum` `6.52 / 9.29 ms`.
- **Finding:** On Apple Metal 3 at `2880x1800` (`5.18M` pixels), `gpu.resolve` sits at its DRAM/TMU bandwidth floor (`~0.73 ms`, reading/writing `rgba16float` `historyTex`/`historyOut` = `~83 MB/frame` plus `sceneColor`/`sceneDepth`/`motionTex`/`reactiveTex`). Meaningful further reduction below `~0.73 ms` requires shrinking `RENDER_TARGETS.history.format` (`rgba16float` -> packed HDR in `packages/core/src/render-targets.ts`, outside `#6148`'s `owns`).

## Verification

- `pnpm --filter @arcward/render exec vitest run --project node src/device/tier1-formats.test.ts src/resolve/`: `8/8` files, `73/73` tests passed.
- Exact-head Stage 2 strict Metal 3 `pnpm check --strict` receipt recorded on `PR #6156`.
