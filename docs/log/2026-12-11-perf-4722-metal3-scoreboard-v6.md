# Apple Metal 3 Hardware GPU Scoreboard v6 + Bench / `GpuTimer` Fixes (`Refs #4722`)

- **Date:** 2026-12-11
- **Tool / Model:** Antigravity (`@render-post`, `[antigravity auto]`)
- **Branch:** `antigravity/fix-bench-gputimer-scenery-defaults` (off `origin/main` `7d5d5f064`, synced through latest green `origin/main`)
- **Issue:** Refs `#4722` (Retina GPU frame `< 6.0 ms` campaign — Post-M3 / Post-`#4969` / Post-`#4984` Apple Metal 3 Scoreboard v6 + two `origin/main` harness/timer blockers fixed)

---

## 1. Two `origin/main` Regressions Found & Fixed to Unblock Scoreboard v6

Running Scoreboard v6 on `origin/main` (`7d5d5f064`) exposed two regressions introduced when `#4969` (`d2cbb1bec`) graduated arrival flags and `#4984` (`f1ef633b5`) turned 52 scenery passes on by default for High quality:

1. **`pnpm bench` timed out on every bare-ring scene (`#4969` regression):**
   - **Root cause:** `app-sector-link-landing` and `first-light` became `defaultEnabled: true` (`#4969`), and `apps/web/src/bench/entry.ts` did not opt scripted `?bench=` or `?benchShot=1` runs out. On bare-ring addresses without `alt=` (`great-noon-walk`, `great-forest-walk`, `macbook-great-bare-high`, `macbook-coastal-high`), `app-sector-link-landing`'s async feature search finished *after* `attachBench` started `followPath` and sent `sim.send({ type: 'setRing', ... })` -> `world.path = null` without emitting `pathDone`, hanging every bare-ring benchmark until timeout.
   - **Fix (`apps/web/src/bench/{shot-clean-view,entry}.ts`):** Added `BENCH_DEFAULT_OPT_OUT_FLAGS = ['app-sector-link-landing', 'first-light']` and `applyBenchDefaultOptOuts(loc, { bench, shotOnly })`, opting scripted `?bench=` runs and `?benchShot=1` reference captures out of async arrival teleport/re-aim (and onboarding overlay on `benchShot`) while preserving explicit caller flag opt-ins (`<flag>`, `no-<flag>`, `-<flag>`).
2. **`GpuTimer` silently truncated tail `gpu.resolve` (`0.72–0.84 ms`) and `gpu.post` (`0.32–0.34 ms`) on High (`#4984` regression):**
   - **Root cause:** Enabling 52 High scenery passes pushed `Renderer` to **89** active segments (`> MAX_SEGMENTS = 64` in `packages/render/src/device/gpu-timer.ts`), emitting `render.too-many-passes` and dropping the tail `resolve` and `post` passes from both per-pass histograms and `gpu.frame` / dynamic-resolution `onFrameTotal`.
   - **Fix (`packages/render/src/device/gpu-timer.ts`):** Raised `MAX_SEGMENTS` `64 -> 128` and `MAX_PASS_WRITES` `128 -> 256` (`SLOTS = 512 <= 4096` WebGPU query limit; `Uint8Array` segment IDs hold `0..127` with 2x headroom; only `16 KiB` total across resolve + 3-slot ring).

---

## 2. Reproducible Commands & Hardware Environment

Executed serialized under `[gpu-lock]` on Apple Silicon hardware (`darwin-arm64`, Headless Chrome `159.0.8154.6`, WebGPU adapter `apple · metal-3`, `isSoftwareAdapter: false`, `gpuMode: hardware`, unquantized timestamps via `--enable-dawn-features=disable_timestamp_query_quantization`, `durationS: 5`):

1. **Standard 6-Scene CLI Suite:**
   ```bash
   pnpm bench great-noon-walk great-forest-walk ref-high-day \
     macbook-great-bare-high macbook-coastal-high macbook-into-the-ground-high \
     --headless --duration 5 \
     --chrome-arg --enable-dawn-features=disable_timestamp_query_quantization \
     --out <scratch>/metal3-scoreboard-v6-cli.json
   ```
2. **Exact `1920x1080` Apples-to-Apples Suite** (`great-noon-walk`, `great-forest-walk`, `ref-high-day`, `viewport: 1920x1080@1x`, matching Scoreboard v5 `1ee2d4895`).
3. **Paired `?flags=no-scenery` Suite** (`great-noon-walk`, `great-forest-walk`, and all 3 `macbook-*-high` Retina scenes) isolating the exact GPU, CPU `render.encode`, and boot cost of `#4984`'s 52 default-on scenery passes.

**Reliability:** **`0` WebGPU, page, or console errors** across all 14 hardware runs (`6/6` CLI + `3/3` `1080p` + `5/5` `no-scenery`).

---

## 3. Executive Summary — All 6 Flagship Scenes (v6 vs Scoreboard v5 `1ee2d4895`)

All `6/6` flagship scenes **PASS** their full-frame GPU budgets with **`0` errors**, and **`macbook-great-bare-high` is now well below the `#4722` `6.0 ms` Retina goal (`5.160 ms`)**:

| Scene | Tier | Resolution (`out -> settled`) | `firstFrame` (ms) | v5 `gpu.frame` `p50` (ms) | **v6 `gpu.frame` `p50 / p95` (ms)** | **Delta vs v5** | v6 `gpu.*` Sum `p50` (ms) | `render.encode` `p50 / p95` (ms) | Errors |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `great-noon-walk` (`1080p`) | `high` | `1920x1080 -> 1920x1080` | 149 | 5.535 | **3.469 / 9.500** | **-2.066 ms (-37.3%)** | 3.875 | 1.623 / 3.584 | 0 |
| `great-forest-walk` (`1080p`) | `low` | `1920x1080 -> 1248x702` | 151 | 3.347 | **6.936 / 11.051** | **+3.589 ms (+107.2%)** *(see §5.1)* | 7.227 | 1.226 / 3.826 | 0 |
| `ref-high-day` (`1080p`) | `high` | `1920x1080 -> 1920x1080` | 241 | 8.346 | **4.429 / 8.602** | **-3.917 ms (-46.9%)** | 4.920 | 1.818 / 5.209 | 0 |
| `macbook-great-bare-high` | `high` | `2880x1800 -> 2429x1518` | 170 | 6.750 | **5.160 / 6.922** | **-1.590 ms (-23.6%)** (`< 6.0 ms`!) | 5.727 | 1.539 / 3.905 | 0 |
| `macbook-coastal-high` | `high` | `2880x1800 -> 2429x1518` | 221 | 6.891 | **6.286 / 6.980** | **-0.605 ms (-8.8%)** | 7.022 | 1.725 / 5.050 | 0 |
| `macbook-into-the-ground-high` | `high` | `2880x1800 -> 2429x1518` | 192 | 8.055 | **7.949 / 9.525** | **-0.106 ms (-1.3%)** | 8.108 | 1.601 / 5.596 | 0 |

*(Default `1280x720` CLI reference: `great-noon-walk` `gpu.frame` `3.169 / 7.272 ms` [sum `3.951 ms`], `great-forest-walk` `960x540` `2.718 / 9.723 ms` [sum `2.821 ms`], `ref-high-day` `5.668 / 6.300 ms` [sum `5.729 ms`]; all `0` errors.)*

---

## 4. Detailed Retina Per-Pass Breakdown (`2880x1800 -> 2429x1518`, `high`, `n = 56–57` steady frames)

| Pass | `macbook-great-bare-high` v5 -> **v6** | `macbook-coastal-high` v5 -> **v6** | `macbook-into-the-ground-high` v5 -> **v6** | Share on `into-the-ground` |
| --- | ---: | ---: | ---: | ---: |
| `gpu.terrain` *(coalesced opaque)* | `2.390` -> **1.606** (`-0.784`) | `3.067` -> **2.699** (`-0.368`) | `4.378` -> **4.011** (`-0.367`) | **50.5%** |
| `gpu.prepass` | `1.319` -> **0.837** (`-0.482`) | `1.218` -> **0.989** (`-0.229`) | `1.534` -> **1.345** (`-0.189`) | **16.9%** |
| `gpu.water` *(+ coalesced scenery!)* | `0.641` -> **0.818** (`+0.177`) | `0.529` -> **0.668** (`+0.139`) | `0.426` -> **0.843** (`+0.417`) | **10.6%** |
| `gpu.resolve` *(subgroups `#4803`)* | `0.898` -> **0.786** (`-0.112`) | `0.739` -> **0.843** (`+0.104`) | `0.636` -> **0.724** (`+0.088`) | **9.1%** |
| `gpu.post` *(bloom seed `#4803`)* | `0.486` -> **0.338** (`-0.148`) | `0.422` -> **0.330** (`-0.092`) | `0.431` -> **0.337** (`-0.094`) | **4.2%** |
| `gpu.clouds` | `0.421` -> **0.337** (`-0.084`) | `0.282` -> **0.285** (`+0.003`) | `0.086` -> **0.086** (`0.000`) | 1.1% |
| `gpu.reflections` | `0.392` -> **0.403** (`+0.011`) | `0.241` -> **0.262** (`+0.021`) | `0.104` -> **0.119** (`+0.015`) | 1.5% |
| `gpu.ambient` | `0.096` -> **0.071** (`-0.025`) | `0.109` -> **0.105** (`-0.004`) | `0.194` -> **0.209** (`+0.015`) | 2.6% |
| `gpu.shadows` | `0.000` -> **0.000** | `0.137` -> **0.111** (`-0.026`) | `0.097` -> **0.097** (`0.000`) | 1.2% |
| `gpu.contact-shadows` | `0.027` -> **0.028** | `0.037` -> **0.031** | `0.030` -> **0.034** | 0.4% |
| `gpu.trees` *(preparePrepass compute)* | `0.000` -> **0.000** | `0.000` -> **0.031** | `0.000` -> **0.031** | 0.4% |
| `gpu.groundcover` *(preparePrepass)* | `0.000` -> **0.000** | `0.000` -> **0.024** | `0.000` -> **0.027** | 0.3% |
| `gpu.tonemap` *(boot only, `n=12–15`)* | `0.420` (`n=7`) -> **0.420** (`n=15`) | `0.381` (`n=7`) -> **0.563** (`n=13`) | `0.567` (`n=7`) -> **0.217** (`n=12`) | *(boot)* |

---

## 5. Paired `Default (52 Scenery ON)` vs `?flags=no-scenery` Cost & Three Actionable Findings

| Scene | `gpu.frame` ON vs OFF (`delta`) | `gpu.water` ON vs OFF (`delta`) | `gpu.atmo-apply` ON vs OFF | `render.encode` CPU ON vs OFF (`delta`) | Boot `tonemap` `n` (ON vs OFF) |
| --- | ---: | ---: | ---: | ---: | ---: |
| `great-noon-walk` (`1080p`) | `3.469` vs `3.323` (`+0.146 ms`) | `0.519` vs `0.315` (`+0.204 ms`) | `0.000` vs `0.028` | `1.623` vs `1.347` (**`+0.276 ms`**) | `13` vs `9` |
| `great-forest-walk` (`1080p low`) | **`6.936` vs `5.282` (`+1.654 ms`!)** | `0.000` vs `0.000` | **`2.303` vs `0.131` (`+2.172 ms`!)** | `1.226` vs `0.850` (**`+0.376 ms`**) | `12` vs `9` |
| `macbook-great-bare-high` | `5.160` vs `4.905` (`+0.255 ms`) | `0.818` vs `0.486` (`+0.332 ms`) | `0.000` vs `0.027` | `1.539` vs `1.207` (**`+0.332 ms`**) | `15` vs `7` |
| `macbook-coastal-high` | `6.286` vs `6.296` (`-0.010 ms`) | `0.668` vs `0.529` (`+0.139 ms`) | `0.000` vs `0.027` | `1.725` vs `1.352` (**`+0.373 ms`**) | `13` vs `8` |
| `macbook-into-the-ground-high` | `7.949` vs `7.416` (`+0.533 ms`) | **`0.843` vs `0.431` (`+0.412 ms`!)** | `0.000` vs `0.028` | `1.601` vs `1.192` (**`+0.409 ms`**) | `12` vs `8` |

### Key Findings (for follow-up `found` / `#4722` issues)

1. **`low`-quality runs (`great-forest-walk` and runtime High->Low switches) still mount & execute all 52 "High-only" scenery passes (`+1.65 ms` GPU, forced dynamic downscale `1440x810 -> 1248x702`):**
   - `resolveBrowserDefaultFlags` only skips `SCENERY_DEFAULT_FLAGS` when `startsOnLowQuality` is true at initial URL parse; when `app.setQuality('low')` runs later (as in `great-forest-walk` or Options Drawer quality toggle), all 52 scenery passes remain active.
   - Bisecting `b1_water_atmo` on `great-forest-walk` dropped `gpu.atmo-hifi-apply` from `2.303 ms -> 0.075 ms` (`gpu.frame` `6.936 -> 2.637 ms`). On `macbook-into-the-ground-high`, individual opt-out pinpointed **`valley-mist` (`-0.176 ms`)** and **`lenticular-caps` (`-0.063 ms`)** as the top coalesced scenery draws inside `gpu.water`.
2. **52 scenery passes add `+0.28 to +0.41 ms` CPU `render.encode` every frame (`+30%` render worker CPU) and nearly double blank-screen boot (`gpu.tonemap` `n = 7–9 -> 12–15`, `~800–1000 ms`):**
   - `Renderer.#initPasses` (`packages/render/src/frame/renderer.ts:1369-1373`) runs `await this.#initSinglePass(...)` (each doing a serial `gpuErrorScope` IPC roundtrip) sequentially across all 89 passes before installing `this.#passes` (blocking sky/terrain/water on all 52 scenery passes). Mounting core passes first and initializing optional scenery passes progressively in bounded batches will cut boot-to-world latency by `~50%`.
3. **#1 `#4722` Retina GPU Optimization Target (`gpu.terrain` + `gpu.prepass` = `5.356 ms`, `67.4%` of `macbook-into-the-ground-high` and `58.7%` of `macbook-coastal-high`):**
   - `macbook-great-bare-high` is already `< 6.0 ms` (`5.160 ms`); `macbook-coastal-high` needs only `-0.29 ms` (`6.286 ms -> < 6.0 ms`); `macbook-into-the-ground-high` (`7.949 ms`) is overwhelmingly `gpu.terrain` (`4.011 ms`, `50.5%`) + `gpu.prepass` (`1.345 ms`, `16.9%`).
   - Top targeted candidates for immediate Metal 3 A/B profiling:
     1. Lower `COARSE_MESH_MIN_LEVEL_HIGH` (`6 -> 4`, `-18% to -21%` terrain triangles in both prepass & color with identical `65x65` textures) + drop redundant `@location(2) parentUv` varying & unconditional `dpdx(pMatUv)`/`dpdy(pMatUv)`.
     2. Skip per-pixel `surfaceNormalTex` + `materialTex` + `detailCoord` derivatives inside `fsPrepass` (only half-res `1.5–4 m` GTAO & `< 45 m` contact shadows read prepass normals).
     3. Tune `terrain-material.wgsl` (`maxAnisotropy` `8 -> 4` on `high`, top-2 layer pruning, `evaluateTerrainSurfaceFar` gradient culling).

---

## 6. Checks Run

- `pnpm exec biome check` on all 5 touched source/test files: **PASS (0 issues)**.
- `pnpm --filter @arcward/render exec vitest run --project node src/device/gpu-timer.test.ts`: **11/11 passed** (including new `> 64` segments / `> 128` pass writes regression test).
- `pnpm --filter @arcward/web exec vitest run --project node src/bench/shot-clean-view.test.ts`: **6/6 passed** (including 4 new `applyBenchDefaultOptOuts` tests).
- `pnpm --filter @arcward/render run typecheck` & `pnpm --filter @arcward/web run typecheck` & `pnpm --filter @arcward/web build`: **PASS**.
- Real Apple Metal 3 `pnpm bench` (`6/6` CLI + `3/3` `1080p` + `5/5` `no-scenery`): **`14/14` hardware runs PASS, `0` errors**, `gpu.resolve` and `gpu.post` captured cleanly on all `89`-pass High runs.
- Uncached full workspace + Chromium/WebGPU `pnpm check` (`3e3a96b21`, `0` cached): **`pnpm check passed on 3e3a96b21 in 87 s`** (`19/19` repo checks `3.2 s`; `@arcward/render:test:node` `300/300` / `2,135/2,135`; `@arcward/web:test:node` `311/311` / `1,814/1,814`; `@arcward/render:test:browser` `180 passed | 1 skipped (181)` / `535 passed | 1 skipped (536)`; `@arcward/web:test:browser` `chromium-isolated` `105/105` / `298/298` + `vitest.copy.config.ts` `22 passed | 1 skipped (23)` / `72 passed | 2 skipped (74)`).
