# 2026-12-09 — `WaterPass` Apple Metal 3 Hardware Profiling & Pipeline Specialization (`Refs #736`)

- **Tool / Model:** Antigravity (`hydrogen-l-tf-high`)
- **Branch:** `antigravity/perf-736-render-water-metal3`
- **Scope (`3` code/test files + log; `0` edits to `pass.browser.test.ts`, `index.ts`, `public.ts`, `packages/core`, `pnpm-lock.yaml`, or `.github/workflows`):**
  - `packages/render/src/water/water.wgsl`
  - `packages/render/src/water/pass.ts`
  - `packages/render/src/water/pass.test.ts`

## What Changed

1. **WGSL Pipeline-Specialized Boolean Overrides (`water.wgsl`, `pass.ts`):**
   - Added module-scope pipeline overrides `W_IS_HERO`, `W_HAS_EMISSIVE`, `W_HAS_SCENE_COPY`, and `W_HAS_REFL` (defaulting `true` so raw `WATER_SHADER_WGSL` tests remain unchanged) and gated the runtime uniform tests (`isHero`, `hasSceneCopy`, `hasReflection`, `dot(emissive, emissive) > 1e-8`) with them so Metal 3 / Dawn can statically eliminate dead laptop/non-emissive/probe-only branches (`vs` 5-to-2 Gerstner octaves, `evaluateSurfaceDetail` 2-phase-to-1-phase ripples, `sceneCopy` refraction + caustics + depth rejection, SSR `reflectionAt`, and `exp(-depthM * 1.2)` emissive glow).
   - Updated `WaterPass.init()` to pass specialized vertex/fragment `constants` on `water.lit` and `W_IS_HERO: 1` on `water.prepass` (`vsPrepass`), keeping `init()` at exactly `3` `createRenderPipeline[Async]` calls.
   - Added a fixed 16-slot `#litPipelines` specialization cache keyed by `(isHero, hasEmissive, hasSceneCopy, hasReflection)` inside `WaterPass` with zero per-frame allocations on cache hits, synchronous `device.createRenderPipeline` lazy compilation when `createRenderPipeline` is available (graceful fallback to `#pipeline` for async-only mocks), and full cleanup in `destroy()`.
2. **Dead Shader Include Cleanup (`pass.ts`):**
   - Removed the unused `DEPTH_RECONSTRUCT_WGSL` compose wrapper from `UNDERWATER_FOG_WGSL`.
3. **Unit Tests (`pass.test.ts`):**
   - Added a Node unit test verifying the `W_*` specialization overrides in `WATER_SHADER_WGSL`, initial `'low'` pipeline constants (`{ W_IS_HERO: 0, W_HAS_EMISSIVE: 0, W_HAS_SCENE_COPY: 0, W_HAS_REFL: 0 }`), `water.prepass` `{ W_IS_HERO: 1 }`, lazy compilation & caching across quality/look/`sceneCopyView`/`reflectionView` transitions, and `destroy()` cleanup.

## Ablation Notes (Apple M4 Pro, `--headless` Chromium Metal 3, 1-Pass-Per-Submit)

- Evaluated 4 paired alternating ABBA rounds before landing:
  - **Kept (`C1_spec4`):** 4-override pipeline specialization + unused `DEPTH_RECONSTRUCT_WGSL` removal gave the cleanest, most consistent laptop and hero savings (`-4.4%` to `-8.7%` `river_low_1440p`, `-1.4%` to `-1.6%` `lake_high_1440p`, `-2.4%` to `-2.6%` `underwater_high_1440p` lit / `-1.3%` to `-1.9%` pre / `-2.8%` `uw`) with `0` `bitDiffs` on hero scenes.
  - **Rejected:** Eager `optDepth` exp threshold + `select` mip/distFade skips regressed `river_low_1440p` (`+5.3%`); deferred register-pressure reshuffling (`C4_vgpr`) was slightly slower (`+0.4%..+0.7%` on `lake`/`marsh`); vertex-interpolated `effFlow` (`C5_vflow`) improved `prepass` slightly (`-1.3%`) while adding `lit` overhead on `river_low`/`underwater` vs `C1_spec4`; substituting `(ndotl + ndotv)` for `dot(N, H)` in GGX broke parity (`maxAbs = 0.52`) when underwater views look up at the underside of the surface (`dot(N, V) < 0` clamped to `0.001`).

## Measurements (Apple M4 Pro, Paired `origin/main` vs Branch ABBA)

Isolated `1`-pass-per-submit WebGPU timestamp queries on rendered `rgba16float` targets (`gpuErrs = 0`, `pageErrs = 0`):

- **8-scene sweep (`rounds = 6` post-warmup alternating `main`/`branch`, `1080p` & `1440p`):**
  - `river_low_1080p`: `lit 0.1952 -> 0.1864 ms (-4.5% p50)` | `litPx = 78,252 / 518,400`, `bitDiffs = 2`, `gt1e3 = 0 (0.0000%)`, `maxAbs = 2.4e-4`
  - `river_high_1080p`: `lit 0.1826 -> 0.1817 ms (-0.5% p50, -1.8% min)` | `pre 0.1156 -> 0.1148 ms (-0.7%)` | `litPx = 78,252 / 518,400`, `bitDiffs = 0` (bit-exact)
  - `river_low_1440p`: `lit 0.1929 -> 0.1817 ms (-5.8% p50, -5.3% min)` | `litPx = 139,179 / 921,600`, `bitDiffs = 4`, `gt1e3 = 0 (0.0000%)`, `maxAbs = 4.9e-4`
  - `lake_high_1440p`: `lit 0.4707 -> 0.4613 ms (-2.0% p50, -0.7% min)` | `pre 0.1707 -> 0.1701 ms (-0.3%)` | `litPx = 521,594 / 921,600`, `bitDiffs = 0` (bit-exact)
  - `sea_high_1440p`: `lit 0.3158 -> 0.3137 ms (-0.7% p50)` | `pre 0.1677 -> 0.1677 ms` | `litPx = 221,770 / 921,600`, `bitDiffs = 0` (bit-exact)
  - `marsh_high_1440p`: `lit 0.6094 -> 0.6105 ms (+0.2% p50)` | `pre 0.2283 -> 0.2277 ms (-0.3%)` | `litPx = 542,327 / 921,600`, `bitDiffs = 0` (bit-exact)
  - `underwater_high_1440p`: `lit 0.4172 -> 0.4120 ms (-1.3% p50, -1.7% min)` | `pre 0.1446 -> 0.1437 ms (-0.6%)` | `uw 0.4704 -> 0.4637 ms (-1.4%)` | `litPx = 921,600 / 921,600`, `bitDiffs = 0` (bit-exact)
- **Stabilized `ROUNDS = 12` confirmation (resolving a single-run `river_high_1440p` DVFS spike `0.2849 -> 0.3178 ms`):**
  - `river_low_1440p`: `lit 0.2149 -> 0.2097 ms (-2.4% p50)` (`bitDiffs = 4`, `gt1e3 = 0`, `maxAbs = 4.9e-4`)
  - `river_high_1440p`: `lit 0.2423 -> 0.2419 ms (-0.2% p50, -0.5% min)` | `pre 0.1595 -> 0.1604 ms` (`bitDiffs = 0`)
  - `lake_high_1440p`: `lit 0.4340 -> 0.4349 ms (+0.2% p50, -0.7% min)` | `pre 0.1697 -> 0.1697 ms` (`bitDiffs = 0`)

Parity note: Hero scenes (`river_high`, `lake_high`, `sea_high`, `marsh_high`, `underwater_high`) measured `0` `bitDiffs` (`maxAbs = 0`) against `origin/main`. Laptop `river_low` showed `2–4` sub-ULP `rgba16float` rounding diffs (`gt1e3 = 0`, `maxAbs = 2.4e-4..4.9e-4`) from Metal constant folding.

## Verification

- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/water/pass.browser.test.ts` — **`1/1 (3/3)` PASS** (Apple M4 Pro)
- `pnpm --filter @arcward/render exec vitest run --project node` — **`150/150 (965/965)` PASS** (`0` raw `performance.now()` in `*.test.ts`)
- `pnpm --filter @arcward/render exec tsc --noEmit` — **PASS**
- `pnpm exec biome check packages/render/src/water/` — **`14/14` PASS**
- `node tools/check/src/cli.ts` — **PASS**
- `pnpm turbo run typecheck lint --affected` — **`42/42` PASS**
- `pnpm --filter @arcward/web build` — **PASS (`716ms`)**
