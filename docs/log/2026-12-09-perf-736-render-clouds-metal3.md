# Session log — Issue #736: Apple Metal 3 CloudsPass march workgroup & composite interior-sky fast path

- **Tool / model:** `[antigravity hydrogen-l-tf-high]`
- **Date:** 2026-12-09
- **Branch:** `antigravity/perf-736-render-clouds-metal3` (atop `origin/main@737bba9a`)
- **Refs:** #736

## Summary

Profiled every subpass of `CloudsPass` (`clouds weather`, `clouds shadow map`, `clouds march`, `clouds reproject`, `clouds composite`) on real Apple Metal 3 hardware and landed two strictly bit-exact optimizations (`0` `rgba16float` texel diffs across all `4` mixed ground + foreground-silhouette + sky scenes up to `2.40M` lit pixels):

1. **Horizon-coherent `(16, 4, 1)` workgroups & clear-weather guard in `CLOUD_MARCH_WGSL` (`packages/render/src/clouds/pass.ts`):**
   - Switched `CLOUD_MARCH_WGSL` from `@workgroup_size(8, 8, 1)` to `@workgroup_size(16, 4, 1)` and updated `#prepareComputeStep` (`marchWgX = Math.ceil(this.#qW / 16)`, `marchWgY = Math.ceil(marchRows / 4)`), improving horizontal ray coherence and halving horizon-row overhang from up to `7` rows to at most `3`.
   - Replaced `abs(t - lastWeatherT) >= 300.0` with `t - lastWeatherT >= 300.0` (`lastWeatherT` initializes/rewinds to `-1e9` and advances monotonically) and moved `typeScale` / `1.0 / max(thickness * typeScale, 1.0)` inside `if (cachedCov >= 0.01)` to skip redundant divisions on clear-weather samples.
2. **Per-tile `isMixed` sky bit (`CLOUD_REPROJECT_WGSL` + `CLOUD_COMPOSITE_WGSL`, `packages/render/src/clouds/pass.ts`):**
   - Extended `CLOUD_REPROJECT_WGSL`'s existing per-workgroup `wgTiles` / `tileFlags` bitmask (`bit 0` = cloudy tile, `bit 1` = mixed/non-pure-sky if any overlapping quarter-res texel has `coord.y >= activeQRows`, `rawD.z < 0.5`, or `rawD.w < 69.95` km) using `atomicOr`.
   - Bound `#tileFlagsBuf` read-only at `@group(0) @binding(7)` in `CLOUD_COMPOSITE_WGSL` vertex stage (OOB-guarded via `tIdx < arrayLength(&tileFlags)` and forced to `1u` on full-strip fallback `0xFFFFFFFFu`) and passed flat `@location(1) @interpolate(flat) isMixed: u32` to `fs`.
   - When `depth <= 0.0 && in.isMixed == 0u`, every bilinear `cloudDepthTex` neighbor in the `32x32` tile is guaranteed `z == 1.0` and `y >= 69.9375 >= 69.9`, skipping the `rgba16float` `cloudDepthTex` bilinear fetch on interior sky tiles while still checking full-res `depthTex` for thin foreground silhouettes (`0` haloing).
- Updated `packages/render/src/clouds/lifecycle.test.ts` to assert `(16, 4, 1)` horizon pruning dispatch counts (`wgX = 4`, `wgY = 6 / 9`) and pin the `isMixed` bit and `CLOUD_MARCH_WGSL` optimizations.

## Ablation Notes (Apple Metal 3, `1` pass per submit, `n = 24..32`)

- **Tested & rejected / kept unchanged:**
  - `CLOUD_SHADOW_COMPUTE_WGSL` (`shadowmap.ts`, `0.033 ms` at `256^2`): `(8, 8, 1)` outperformed `(16, 4, 1)` (`+10.3%`), `(16, 8, 1)` (`+4.8%`), `(16, 16, 1)` (`+0.8%`), and `(32, 2, 1)` (`+29.4%`); left untouched.
  - Moving `CLOUD_MARCH_WGSL` uniform lighting into `var<workgroup> wgLit` regressed `p50` (`0.350 -> 0.371 ms`) due to barrier overhead; hoisting light-loop coverage threshold was neutral (`0.358 vs 0.350 ms p50`); computing `clip1` in `CLOUD_COMPOSITE_WGSL` fragment shader instead of vertex varying was flat/slightly slower on mixed frames (`+1.6% p50`). Dropped all three.
  - On isolated `CLOUD_COMPOSITE_WGSL` (`2560x1440`), skipping `bd = textureSampleLevel(cloudDepthTex, ...)` on sky (`c_skip_bd`) cut runtime by `-16.2%` min / `-19.7%` p50 (`0.119 -> 0.096 ms`).
  - On isolated `CLOUD_MARCH_WGSL` (`2560x1440`), `wg_16x4_opt` cut runtime by `-4.0%` min / `-8.0%` p50 (`0.378 -> 0.348 ms`, `0` diffPx).

## Final Apple Metal 3 End-to-End Parity & ABBA (`origin/main` vs branch, `n = 24` alternating rounds, `0` GPU errors)

### `rgba16float` Parity (8 temporal frames, ground plane + 200 m foreground rock spire + sky)

| Scene | Lit Pixels | Diff Pixels | `> 1e-3` | `maxAbs` |
| --- | ---: | ---: | ---: | ---: |
| `hero-1440p-noon-mixed` (`2560x1440`) | `2,044,112 / 3,686,400` | `0` | `0` | `0` |
| `hero-1080p-noon-mixed` (`1920x1080`) | `1,153,567 / 2,073,600` | `0` | `0` | `0` |
| `hero-1440p-overcast-steep` (`2560x1440`, `pitch=0.45, cov=0.78`) | `2,396,557 / 3,686,400` | `0` | `0` | `0` |
| `laptop-1080p-noon-mixed` (`1920x1080`) | `1,147,542 / 2,073,600` | `0` | `0` | `0` |

### Paired Subpass & Total Timing (`ms`)

| Scene | Base Total (`min / p50`) | `base_dup` (`dMin / dP50`) | New Total (`min / p50`) | Delta (`dMin / dP50`) | Subpass breakdown (`base -> new` p50 ms) |
| --- | ---: | ---: | ---: | ---: | --- |
| `hero-1440p-noon-mixed` | `0.481 / 0.527` | `+0.25% / -2.09%` | **`0.458 / 0.498`** | **`-4.84% / -5.52%`** | `march` `0.380 -> 0.364`, `composite` `0.094 -> 0.087`, `reproj` `0.046 -> 0.046` |
| `hero-1080p-noon-mixed` | `0.291 / 0.321` | `+5.35% / +1.23%` | **`0.295 / 0.318`** | `+1.38% / -1.12%` | `march` `0.244 -> 0.240`, `composite` `0.051 -> 0.048`, `reproj` `0.028 -> 0.029` |
| `hero-1440p-overcast-steep` | `0.515 / 0.535` | `+1.09% / +1.67%` | **`0.513 / 0.532`** | `-0.40% / -0.60%` | `march` `0.374 -> 0.376`, `composite` `0.106 -> 0.100`, `reproj` `0.054 -> 0.056` |
| `laptop-1080p-noon-mixed` | `0.213 / 0.225` | `+3.15% / +1.42%` | **`0.208 / 0.219`** | **`-2.04% / -2.94%`** | `march` `0.147 -> 0.144`, `composite` `0.051 -> 0.048`, `reproj` `0.028 -> 0.029` |

## Verification

- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/clouds/pass.browser.test.ts src/clouds/noise.browser.test.ts`: PASS (`2/2` files, `5/5` tests; `shadowRelErr = 0.17%`, `bakeShape 128^3 = 1.57 ms`, `0` errors)
- `pnpm --filter @arcward/render exec vitest run --project node`: PASS (`150/150` files, `964/964` tests)
- `pnpm exec biome check packages/render/src/clouds/pass.ts packages/render/src/clouds/lifecycle.test.ts docs/log/2026-12-09-perf-736-render-clouds-metal3.md`: PASS
- `pnpm --filter @arcward/render exec tsc --noEmit`: PASS
- `node tools/check/src/cli.ts`: PASS
- `pnpm turbo run typecheck lint --affected`: PASS
- `pnpm --filter @arcward/web run build`: PASS
