# 2026-12-08 — Perf profiling & fragment optimization for `render/atmosphere-hifi` (`#361`)

- **Tool / model:** Antigravity (`auto`)
- **Branch / PR:** `antigravity/perf-361-atmosphere-hifi` (off `98527a3`) · PR `#445` (`Refs #361`)
- **Issue:** `#361` — `render/atmosphere-hifi: hero tier atmosphere GPU time is over its 1.1 ms budget on Apple Metal 3 (1.53 ms p50); laptop tier is marginal on p95`
- **Adapter:** `apple · metal-3` (`darwin-arm64`, headless Chrome `159.0.8154.6`, `timestamp-query`)

## Diagnosis (what actually costs time on Apple Metal 3)

Controlled single-pass-per-submit (`await queue.onSubmittedWorkDone()` between encodes, avoiding multi-pass TBDR timestamp overlap) profiling against null fragment shaders with identical render-pass descriptors (`rgba16float` `loadOp: 'load'`, `storeOp: 'store'`, `depth32float` `depthReadOnly: true`, bottom 50% reversed-Z depth `0.0005`, top 50% `0.0`, `orbital` preset) established three facts:

1. **Dynamic clock scaling (`~3.74×`) and multi-pass TBDR timestamp overlap dominate raw workbench readings.**
   - On `apple · metal-3`, a null half-screen sky pass at `1920×1080` measures `0.142 ms` (`0.162 ms` paced at 60 Hz) at the low idle P-state vs `0.038 ms` once continuous back-to-back submits boost the GPU clock (`3.74×`).
   - In the full multi-pass headless workbench (`render-atmosphere-hifi.ts`), plain full-screen `gpu.tonemap` reports `1.448 ms` p50 / `2.099 ms` p95 at `1920×1080` (`1.576 / 1.674 ms` in baseline `98527a3`) and M1 `gpu.atmosphere` reports `1.436 / 2.647 ms` p50/p95 (`1.427 / 1.469 ms` in baseline) — confirming that raw workbench pass timestamps above `1.1 ms` include low-clock DVFS and inter-pass tile overlap.
2. **`hifi-sky.wgsl` was ALU/register-heavy (`~4.5–4.9×` the null pass at `1920×1080`).**
   - Bottom-up ablation at `1920×1080` (idle P-state, `null = 0.160–0.162 ms`) isolated:
     - `hifiSampleSkyView` (`atan2` + `asin` + `sqrt` + `textureSampleLevel`): only `+0.013 ms` over null (`0.175 ms` total) — not a bottleneck.
     - Unconditional monolithic compilation of all three `lightKind` schemes (including Scheme C's 385-line `evalArtificialSourcePrecomputed`) plus exosphere/outer-hull cylinder branches and a 16-float `select(sky.fallback, frame.light, ...)` hoisted ahead of pure-sky fragments.
     - Unconditional two-layer 3D Voronoi starfield + galactic dust band (`atan2` + `exp` + 4-tap `hskyVnoise2`) running even during bright daylight (`localSkyLight = 1.0`, `starFade = 0.04`) and glowing civil twilight horizons (`~0.15–0.19 ms` at idle clock), plus 4 separate 3D hashes per hit star cell.
3. **`atmo-hifi-apply` (`apply.wgsl`) is already well below budget in isolation**, with `~30–40%` of its ALU delta over the null pass spent running curved air-shell / rim-wall clipping geometry on near-field terrain fragments that cannot reach either rim wall, the inner top of atmosphere, `HIFI_HORIZON_CAP_M` (`450 km`), or the `froxelMaxDistM` Sky-View tail. On vacuum rings, it also still opened a full-screen `rgba16float` load/store render pass only to return `(0, 0, 0, 1)`.
4. **Compute prepare pass (`gpu.atmosphere-hifi`) was already well under budget** (`0.077 / 0.123 ms` vs `0.60 ms` hero, `0.031 / 0.069 ms` vs `0.40 ms` laptop). Profiling separate vs single merged compute pass encoders for `skyview + skylight + froxel` measured identically (`0.302 ms`), so compute encoding in `pass.ts` was left unchanged.

## Rejected experiment (kept out of the PR)

- Splitting `hifi-sky` inside the same `GPURenderPassEncoder` into a base pure-sky fullscreen draw (`fsSkyBase`, `0.328 ms` idle noon / `0.461 ms` idle dusk at `1080p`) plus an overlaid arch/rim-wall draw (`fsSkySurface` with `discard`):
  - Fullscreen second draw regressed severely due to `discard`/register overhead over empty sky (`1.041 ms` dusk / `0.883 ms` noon vs `0.776 / 0.768 ms` baseline).
  - Restricting Draw 2 to a conservative 256-segment vertex-generated bounding ribbon recovered to `0.593 ms` noon (only `0.020 ms` / `3%` ahead of single-draw `0.613 ms`) and remained `0.007 ms` *slower* than single-draw at dusk (`0.728` vs `0.721 ms`) because horizon segments + rim-wall ribbons still touch tiles across the lower sky, with higher complexity and `0.12%` vs `0.02%` golden diff.
  - Dropped in favor of the cleaner single-draw specialized shader below, which beats the `98527a3` baseline across every scene and resolution while holding `0.02%` golden parity.

## Changes shipped

- [hifi-sky.wgsl](../../packages/render/src/atmosphere-hifi/hifi-sky.wgsl) & [hifi-sky-pass.ts](../../packages/render/src/atmosphere-hifi/hifi-sky-pass.ts):
  - Added pipeline-overridable constants `HSKY_LIGHT_KIND` (default `3u` dynamic), `HSKY_STAR_MODE` (default `2u` full), and `HSKY_INSIDE_AIR` (default `false` general) — keeping raw `HIFI_SKY_SHADER_WGSL` (`vs`/`fs`) fully backwards-compatible.
  - Cached single-draw specialized pipelines in `HifiSkyPass` (precompiling the active ring's general variant plus inside-air star modes `0`, `1`, `2` asynchronously during `init()`, selecting `insideAir` directly from the packed float32 uniform words so CPU and shader predicates match bit-for-bit):
    - `starMode = 0` (`insideAir && skyLight >= 0.85`): strips starfield and galactic band in bright daylight.
    - `starMode = 1` (`insideAir && 0.22 <= skyLight < 0.85`): keeps bright procedural stars (`130.0` layer) visible in dark twilight sky while stripping the faint `270.0` layer and sub-threshold galactic dust band.
    - `starMode = 2` (`!insideAir || skyLight < 0.22`): full two-layer starfield + galactic dust band for deep twilight, night, exosphere, and vacuum.
  - Added contrast-based early returns inside `hskyStarfieldVisible` so pixels in bright glowing horizons skip star hashing when masked by atmospheric in-scatter.
  - Packed star cell jitter (`xyz`) and temperature from one secondary `hskyHash3u` call (down from 4) with a squared-distance reject before `sqrt`/`smoothstep`.
  - Moved `frame.light` vs `sky.fallback` selection into `hskySampleSurfaceLight` (called only on wall/arch surface hits) and guarded negligible exponential star glare tails (`ang < alpha * 18.0`, corona `ang < effAlpha * 48.0`, `< 1e-5` contribution).
  - Updated stale header comment from `order 240` to `SKY_PASS_ORDER` (`260`).
- [apply.wgsl](../../packages/render/src/atmosphere-hifi/apply.wgsl):
  - Added an exact inside-air near-field fast path when `0 <= distM <= dSafe`, where `dSafe = min(min((airThicknessM - camH) * 0.999, HIFI_HORIZON_CAP_M), min(froxelMaxDistM, halfW - abs(camU)))`. Inside that radius, a ray strictly cannot hit a rim wall, exit/re-enter the concentric inner air shell, exceed `hifiNearCoveredDist`, or enter the `SkyViewLUT` tail blend, so fragments go straight to the single trilinear 3D froxel lookup.
- [tiers.ts](../../packages/render/src/atmosphere-hifi/tiers.ts), [pass.ts](../../packages/render/src/atmosphere-hifi/pass.ts), & [apply-pass.ts](../../packages/render/src/atmosphere-hifi/apply-pass.ts):
  - Added additive `readonly isVacuum: boolean` to `HifiAtmosphereResources` (tracking `p.isVacuum || p.airThicknessM <= 0`, reset in `destroy()`). Existing views/buffers consumed by reflection probes and clouds are untouched.
  - Early-returned from `AtmosphereHifiApplyPass.encode()` when `res.isVacuum` is `true`, skipping the render pass completely on vacuum rings (`0` render passes encoded).
- [pass.browser.test.ts](../../packages/render/src/atmosphere-hifi/pass.browser.test.ts):
  - Added regression test exercising all three specialized inside-air sky star modes (`0.5`, `0.255`, `0.0`) and verifying `atmo-hifi apply` encodes `0` render passes on a vacuum ring and resumes (`>= 1`) when switching back to `orbital`.

## Measurements (`apple · metal-3`, headless Chrome `159.0.8154.6`, `0` errors)

### 1. Isolated same-process interleaved A/B (`98527a3` vs working tree, `n = 24` alternating submits/cell)

Single pass per submitted command buffer (`await queue.onSubmittedWorkDone()` after each submit — no inter-pass TBDR timestamp overlap). The first three `night-0.000` blocks ran while the GPU was still at its lower idle P-state (`skyNull` p50 `0.071–0.142 ms`); by `dusk-0.255` and `noon-0.500`, continuous submits boosted the GPU cleanly to its sustained active P-state (`skyNull` p50 `0.019–0.020 ms` at `1248×702`, `0.038 ms` at `1920×1080`, `0.065–0.068 ms` at `2560×1440`). All `18/18` cells improved on both `min` and `p50`:

| Scene | Internal size | P-state (`skyNull` p50) | `hifi-sky` orig p50 / p95 (ms) | `hifi-sky` new p50 / p95 (ms) | `sky` p50 Δ | `sky` ALU Δ over null | `apply` null p50 | `apply` orig p50 / p95 (ms) | `apply` new p50 / p95 (ms) | `apply` p50 Δ | `apply` ALU Δ over null |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `night-0.000` (`s2`) | `1248×702` | low (`0.071`) | `0.377 / 0.454` | `0.362 / 0.586` | `-4.0%` | `-4.9%` | `0.073` | `0.121 / 0.129` | `0.105 / 0.106` | `-13.2%` | `-33.3%` |
| `night-0.000` (`s2`) | `1920×1080` | low (`0.142`) | `0.774 / 0.894` | `0.745 / 0.950` | `-3.7%` | `-4.6%` | `0.144` | `0.242 / 0.254` | `0.207 / 0.208` | `-14.5%` | `-35.7%` |
| `night-0.000` (`s2`) | `2560×1440` | low (`0.140`) | `0.733 / 1.328` | `0.703 / 1.679` | `-4.1%` | `-5.1%` | `0.140` | `0.232 / 0.415` | `0.197 / 0.357` | `-15.1%` | `-38.0%` |
| `dusk-0.255` (`s1`) | `1248×702` | active (`0.020`) | `0.086 / 0.103` | `0.072 / 0.084` | **`-16.3%`** | **`-21.2%`** | `0.020` | `0.030 / 0.034` | `0.027 / 0.030` | **`-10.0%`** | **`-30.0%`** |
| `dusk-0.255` (`s1`) | `1920×1080` | active (`0.038`) | `0.174 / 0.196` | `0.144 / 0.163` | **`-17.2%`** | **`-22.1%`** | `0.039` | `0.059 / 0.073` | `0.051 / 0.057` | **`-13.6%`** | **`-40.0%`** |
| `dusk-0.255` (`s1`) | `2560×1440` | active (`0.065`) | `0.292 / 0.295` | `0.238 / 0.251` | **`-18.5%`** | **`-23.8%`** | `0.067` | `0.100 / 0.139` | `0.087 / 0.097` | **`-13.0%`** | **`-39.4%`** |
| `noon-0.500` (`s0`) | `1248×702` | active (`0.019`) | `0.086 / 0.209` | `0.065 / 0.069` | **`-24.4%`** | **`-31.3%`** | `0.020` | `0.030 / 0.030` | `0.027 / 0.027` | **`-10.0%`** | **`-30.0%`** |
| `noon-0.500` (`s0`) | `1920×1080` | active (`0.038`) | `0.170 / 0.173` | `0.127 / 0.138` | **`-25.3%`** | **`-32.6%`** | `0.039` | `0.059 / 0.059` | `0.051 / 0.052` | **`-13.6%`** | **`-40.0%`** |
| `noon-0.500` (`s0`) | `2560×1440` | active (`0.068`) | `0.326 / 0.381` | `0.240 / 0.456` | **`-26.4%`** | **`-33.3%`** | `0.072` | `0.110 / 0.128` | `0.095 / 0.109` | **`-13.6%`** | **`-39.5%`** |

*(On active clock — including full native `2560×1440` `1.00×` hero scale — isolated `hifi-sky` + `atmo-hifi-apply` sum to `0.325 ms` p50 / `0.348 ms` p95 at dusk and `0.335 ms` p50 at noon against the `1.10 ms` hero budget. In isolated low-P-state runs, `night-0.000` `hifi-sky` remains `0.745 ms` p50 / `0.950 ms` p95 at `1080p` and `apply` stays well under budget at `0.207 / 0.208 ms`.)*

### 2. Full workbench GPU check (`pnpm bench --headless --gpu-check render-atmosphere-hifi`)

Regenerated [2026-12-08-render-atmosphere-hifi.md](./gpu/2026-12-08-render-atmosphere-hifi.md) and its 13 `1920×1080` PNGs from `d2a286bd669e` + the final working-tree edits (same scene & 6 s pan as baseline `98527a3` / `1e7b03950571`; `2560×1440` is not measured by that script). Scored strictly on **p95** (`tools/bench/src/compare.ts` convention):

| Tier (internal size) | Row | Baseline `98527a3` p50 / p95 | Post-fix p50 / p95 | Budget ms | On p95 |
| --- | --- | ---: | ---: | ---: | --- |
| Hero (`1920×1080`, `37.8 fps`) | `gpu.atmosphere-hifi` (prepare) | `0.077 / 0.123` | `0.103 / 0.163` | `0.60` | **PASS** |
| Hero (`1920×1080`) | `gpu.hifi-sky` (sky) | `1.244 / 1.330` | **`1.139`** / `1.798` | `0.60` | **OVER** |
| Hero (`1920×1080`) | `gpu.atmo-hifi-apply` (atmosphere) | `1.459 / 1.563` | **`1.340`** / `1.942` | `0.50` | **OVER** |
| Hero (`1920×1080`) | `gpu.hifi-sky` + `gpu.atmo-hifi-apply` | `2.703 / 2.893` | **`2.479`** / `3.740` | `1.10` | **OVER** |
| Hero (`1920×1080`) | `gpu.atmosphere-hifi` + `gpu.atmo-hifi-apply` | `1.535 / 1.686` | **`1.443`** / `2.106` | `1.10` | **OVER** |
| Hero (`1920×1080`) | Scale refs: `gpu.tonemap` · M1 `sky` · M1 `atmosphere` | `1.576/1.674` · `1.168` · `1.427/1.469` | `1.448/2.099` · `1.157` · `1.436/2.647` | — | *(context)* |
| Laptop (`1248×702`, `41.3 fps`) | `gpu.atmosphere-hifi` (prepare) | `0.031 / 0.069` | `0.033 / 0.069` | `0.40` | **PASS** |
| Laptop (`1248×702`) | `gpu.hifi-sky` (sky) | `0.679 / 0.719` | **`0.625`** / `1.645` | `0.50` | **OVER** |
| Laptop (`1248×702`) | `gpu.atmo-hifi-apply` (atmosphere) | `0.784 / 0.823` | **`0.727`** / `1.362` | `0.40` | **OVER** |
| Laptop (`1248×702`) | `gpu.hifi-sky` + `gpu.atmo-hifi-apply` | `1.462 / 1.542` | **`1.352`** / `3.007` | `0.90` | **OVER** |
| Laptop (`1248×702`) | `gpu.atmosphere-hifi` + `gpu.atmo-hifi-apply` | `0.814 / 0.892` | **`0.759`** / `1.431` | `0.90` | **OVER** |
| Laptop (`1248×702`) | Scale ref: `gpu.tonemap` | `0.838 / 0.872` | `0.773 / 1.573` | — | *(context)* |

- **Why p50 dropped while p95 rose in this single workbench run:** Hero `p50` fell on both `gpu.hifi-sky` (`1.244 → 1.139 ms`, `-8.4%`, now below M1 `gpu.sky` `1.157 ms`) and `gpu.atmo-hifi-apply` (`1.459 → 1.340 ms`, `-8.2%`, now below both M1 `gpu.atmosphere` `1.436 ms` and `gpu.tonemap` `1.448 ms`), and laptop `p50` fell on both `gpu.hifi-sky` (`0.679 → 0.625 ms`, `-8.0%`) and `gpu.atmo-hifi-apply` (`0.784 → 0.727 ms`, `-7.3%`, below `gpu.tonemap` `0.773 ms`). At `n = 14–17` histogram flushes, a single transient clock dip lifted `p95` across *every* pass simultaneously (`gpu.terrain` `1.365 → 2.647 ms`, `gpu.tonemap` `1.674 → 2.099 ms`, M1 `gpu.atmosphere` `1.469 → 2.647 ms`).
- Continuous 4 s hero sun sweep (`240` SkyView+SkyLight rebuilds): `gpu.atmosphere-hifi` `0.232 / 0.254 ms`, `gpu.atmo-hifi-apply` `1.260 ms`.
- **Keeping `#361` open (`Refs #361`):** Because raw overlapped workbench `p95` rows remain `OVER` (and closing `#361` requires either a dedicated non-overlapped GPU benchmark harness methodology or budget/render-pass consolidation at the frame-graph level — e.g. folding aerial perspective lookup into opaque shading / tone-map once `#152` integrates), PR `#445` uses `Refs #361`.

## Verification

- `pnpm --filter @arcward/render exec biome check src/atmosphere-hifi` — PASS (`16` files, 0 errors/warnings).
- `pnpm --filter @arcward/render exec tsc --noEmit` — PASS.
- `node tools/check/src/cli.ts` — PASS (`layers, imports, determinism, task files, wgsl`).
- `pnpm --filter @arcward/render exec vitest run --project node src/atmosphere-hifi` — PASS (`3/3` files, `9/9` tests, `451 ms`).
- `pnpm --filter @arcward/render exec vitest run src/atmosphere-hifi/pass.browser.test.ts` — PASS (`1/1` file, `5/5` tests, `925 ms`; `small-ring` grazing-ray max step **`1.1`**, `128×72` golden **`0.02%`** pixels differ, vacuum apply skip verified `0` passes on vacuum / `>= 1` on `orbital`, star modes `0/1/2` error-free).
- `pnpm bench --headless --gpu-check render-atmosphere-hifi` — PASS (exit `0`, `0` errors). Visually inspected updated `ref-01-first-light.png`, `ref-02-into-the-star.png`, `ref-03-high-day.png`, `ref-04-long-dusk.png`, `ref-05-arch.png`, `compare-m15-orbital-lowsun.png`, and `compare-small-arch-1.0.png` (stars intact at dusk/first-light, clean daylight gradient, razor-sharp horizon-to-zenith arch with zero seam).
