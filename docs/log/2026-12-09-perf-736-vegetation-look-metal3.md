# Log: 2026-12-09 Apple Metal 3 Audit & WGSL Optimization of `vegetation-look` (`Refs #736, #162`)

- **Tool / Model:** `[antigravity gemini-flash-next]` (`worldgen-terrain`)
- **Branch:** `antigravity/perf-736-vegetation-look`

## What Was Audited & Changed

Audited `packages/render/src/vegetation-look/{foliage.wgsl,wind.wgsl,preview-shader.ts}` and their default-on bare-`/` callers (`TreesPass` in `packages/render/src/trees/pass.ts` and `GroundCoverPass` in `packages/render/src/groundcover/pass.ts`) on real Apple Metal 3 hardware (`apple metal-3`, WebGPU `timestamp-query`, headless Chromium).

1. **`packages/render/src/vegetation-look/foliage.wgsl`**
   - **`shadeFoliage` (runs per fragment on all `TreesPass` + `GroundCoverPass` pixels):**
     - Computed `vDotL = dot(V, L)` once and eliminated 3D vector construction/normalization of `backVec = foliageSafeNormalize(L + N * 0.35, L)` and `halfVec = foliageSafeNormalize(L + V, N)` via unit-vector identities `|L + 0.35*N|^2 == 1.1225 + 0.7 * ndotl` and `|L + V|^2 == 2 + 2 * vDotL`, `dot(N, L + V) == ndotl + curNdotv`.
     - Replaced `dot(-N, L)` with `-ndotl` (`revWrap = max(0.40 - ndotl, 0.0) * (1.0 / 1.40)`).
     - Preserved `#1722` `#668` safety (`inverseSqrt(max(..., 1e-10))`, collinear `hLen2 <= 1e-10` -> `ndoth = 1.0`, `NaN`/`0` early exits, exact `foliageSafeNormalize` helper).
   - **`foliageTransmissionTint`:** Replaced `safeAlb / luma` (`3` divisions) and scalar sum division with reciprocal multiplications (`invLuma`, `invSum`).
   - **`foliageClumpDetail`:** Guarded `foliageNoise3(detailPos * 3.4 + ...)` under `if (microFade > 0.0)` so `75..220 m` evaluations skip 8 dead 3D lattice hashes when `microFade == 0.0`.
   - **Rejected ablation:** Tested `vec4<u32>` lattice hashing (`foliageHash4z`) in `foliageNoise3` vs scalar `foliageHash3`; batched Metal 3 ABBA showed `+2.2%` on `clump` (`31.7193 -> 32.4063 ms`) and `+5.9%` on `preview_clump_only`, so `foliageNoise3` keeps scalar hashing.

2. **`packages/render/src/vegetation-look/wind.wgsl`**
   - Vectorized lattice/phase period wrapping (`windWrapPeriod2`, `windWrapPeriod4`), hoisted row/column integer hash multiplies in `windNoisePeriodic` via `windHash2Mixed` (keeping scalar hashes after `vec4<u32>` hashing regressed `+2.2%..+4.8%` on `wind`), replaced `sqrt(speed2)` + `/` with `inverseSqrt(max(..., 1e-8))`, and replaced `dot(horiz, horiz)` with orthonormal `along * along + lateral * lateral`.
   - Preserved `windWrapPeriod(v, period, invPeriod)` signature and `#828` `w >= 0.0 && w < period` `NaN` fallback, and kept channel-independent time wrapping in `windTreeDisplacement` via `windWrapPeriod4`.

3. **`packages/render/src/vegetation-look/preview-shader.ts`**
   - Skipped `leafFlutter` + `foliageClumpDetail` inside `renderTree` when `!useBacklit` (opaque / left-split view), skipped `farForestTerrainColor` when `!(useBacklit && tG > 1800.0)`, and skipped `windAt` + `windBladeDisplacementFromSample` (also reusing `wSample` instead of calling `windAt` twice) past `nearMask <= 0.0` (`>= 44 m`).

4. **`packages/render/src/vegetation-look/vegetation-look.test.ts`**
   - Added regression assertions covering `microFade > 0.0`, safe `inverseSqrt(max(..., 1e-10))` bounds, `windHash2Mixed`/`windWrapPeriod4`, and `preview-shader.ts` `useBacklit`/`nearMask` guards (`0` `performance.now()`).

## Apple Metal 3 Hardware Measurements (`apple metal-3`, `hasTs=true`, `0` WebGPU errors)

### 1. Batched Steady-State ABBA Micro-Ablation (`1440p`, `WARMUP_QUADS=2`, `RUN_QUADS=8`, `BATCH=4`)
| Probe | `v0 p50 / p95 (ms)` | `v1 p50 / p95 (ms)` | Delta `p50` | `rgba16float` `maxAbsDiff` / `diffPct (>0.001)` |
| --- | --- | --- | --- | --- |
| `calib_v0_vs_v0_1440p` | `6.6298 / 6.9772` | `6.5914 / 6.8657` | `-0.6%` | `0` / `0.0000%` |
| `shade_alg_1440p` (16x loop) | `6.7061 / 6.9295` | `5.5290 / 5.7576` | **`-17.6%`** | `0.003906` / `0.0358%` |
| `clump_vec4_1440p` (rejected) | `31.7193 / 32.7334` | `32.4063 / 32.8406` | `+2.2%` | `0.003906` / `0.0120%` |
| `wind_hoist_1440p` (16x loop) | `20.1005 / 20.7844` | `19.7735 / 20.2133` | `-1.6%` | `0.007813` / `0.0088%` |

### 2. Final `HEAD` vs Edited Shaders Paired ABBA (`WARMUP=3`, `QUADS=12`, per-pass encoders)
Note: `calib_v0_vs_v0_1440p` on unbatched single-submit passes showed `-4.1%` (`2.1671 -> 2.0774 ms`), while batched steady-state above confirmed `-0.6%` instrument noise floor.

| Probe | `v0 p50 / p95 (ms)` | `v1 p50 / p95 (ms)` | Delta `p50` | `rgba16float` `maxAbsDiff` / `diffPct (>0.001)` |
| --- | --- | --- | --- | --- |
| `shade_1080p` (16x `shadeFoliage`) | `1.1349 / 1.3351` | `1.0107 / 1.4264` | **`-10.9%`** | `0.003906` / `0.0349%` |
| `shade_1440p` (16x `shadeFoliage`) | `2.0169 / 2.5745` | `1.7293 / 2.1232` | **`-14.3%`** (`-17.5%` p95) | `0.003906` / `0.0358%` |
| `wind_1080p` (16x loop) | `3.5091 / 3.7612` | `3.4577 / 4.1679` | `-1.5%` | `0.007813` / `0.0080%` |
| `wind_1440p` (16x loop) | `6.4549 / 7.2469` | `6.5300 / 6.7965` | `+1.2%` (`-6.2%` p95) | `0.007813` / `0.0088%` |
| `clump_far_110m_1440p` | `9.0490 / 9.7168` | `8.7269 / 9.1544` | **`-3.6%`** | `0` / `0.0000%` (bit-exact) |
| `caller_real_1440p` (wind + 2x shade) | `0.4657 / 0.6433` | `0.4534 / 0.6520` | **`-2.6%`** | `0.000488` / `0.0000%` |
| `preview_backlit_1440p` (`mode=0`) | `3.4559 / 3.7521` | `3.1691 / 3.6370` | **`-8.3%`** | `0.000977` / `0.0000%` |
| `preview_split_1440p` (`mode=2`) | `3.2226 / 3.7685` | `3.2275 / 3.7947` | `+0.2%` | `0.000977` / `0.0000%` |

## Verification Results

- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/vegetation-look/ src/trees/pass.browser.test.ts src/groundcover/pass.browser.test.ts`: `3/3` files (`20/20` tests) PASS in `3.36s` (`[render-trees] warm encode CPU max=0.100 ms`).
- `pnpm --filter @arcward/render exec vitest run --project node`: `127/127` files (`846/846` tests) PASS in `5.99s` (includes `src/vegetation-look/vegetation-look.test.ts`).
- `pnpm exec biome check packages/render/src/vegetation-look/`: `6` files checked, `0` fixes (`36ms`).
- `pnpm --filter @arcward/render exec tsc --noEmit`: PASS.
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
- `pnpm exec turbo run typecheck lint --affected`: `14/14` tasks PASS.
- `pnpm --filter @arcward/web build`: PASS in `687ms`.
