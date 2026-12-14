# Post-Fix Apple Metal 3 Verification & `/benchmarks` Refresh Log (`#5833`)

- **Date:** 2026-12-13
- **Issue:** `#5833` (`Refs #4853`)
- **Measured Commit (`origin/main`):** `1d59114ce` (`darwin-arm64`, headless Chromium, `apple · metal-3`, `isSoftwareAdapter: false`, unquantized WebGPU timestamps)

## 1. Whole-Page Apple Metal 3 Results (`1d59114ce`)

| Scenario | URL & Flags | Settled Canvas | `gpu.frame` `p50 / p95` (ms) | `gpuSum` `p50 / p95` (ms) | `render.frame` `p50` (ms) | `sim.tick` `p50` (ms) | Page / WebGPU Errors |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: |
| **Meadow High** | `/r/amber-hollow?class=great&t=0.35&q=high` | `2560×1440` | `8.164 / 12.060` | `11.257 / 17.961` | `1.551` | `0.212` | `0` (`dev` `/sw.js` MIME notice only) |
| **Storm High** | `/r/storm-span?class=small&t=0.35&q=high` | `2560×1440` | `9.005 / 11.127` | `10.859 / 13.911` | `1.519` | `0.154` | `0` |
| **Cave High** | `/r/amber-hollow?class=great&t=0.35&q=high&flags=underground-caves,caves-lighting` | `2560×1440` | `7.753 / 9.415` | `9.371 / 11.903` | `1.424` | `0.182` | `0` |
| **Small Ring Fauna** | `/r/amber-hollow?class=small&t=0.35&q=high&flags=fauna,ecology` | `2560×1440` | `7.350 / 8.875` | `10.598 / 13.154` | `1.606` | `0.168` | `0` |
| **Meadow Laptop Low** | `/r/amber-hollow?class=great&t=0.35&q=low` | `2160×1350` | `6.031 / 7.002` | `6.927 / 9.082` | `1.018` | `0.094` | `0` |
| **Storm Laptop Low** | `/r/storm-span?class=small&t=0.35&q=low` | `2160×1350` | `6.296 / 9.607` | `8.077 / 11.026` | `1.119` | `0.090` | `0` |
| **Digging High** | `/r/amber-hollow?class=great&t=0.35&q=high&flags=digging` (`Q` + 3 carves) | `2560×1440` | `7.985 / 13.005` | `11.102 / 16.965` | `1.476` | `0.197` | `0` |
| **Sidekick High** | `/r/amber-hollow?class=great&t=0.35&q=high&flags=sidekick` | `2560×1440` | `6.942 / 8.714` | `9.646 / 12.512` | `1.453` | `0.184` | `0` |

## 2. Isolated Pass Re-Checks (`packages/render`, `apple · metal-3`, `f16=true`, `software=false`)

- **`HeroLandmarksPass` (`#5716`):** `1080p high` (`17` drawn, `6` calls): **`0.0641 ms p50` / `0.1410 ms p95`** (Storm whole-page `gpuSum p50` dropped **`12.819 ms -> 10.859 ms`**).
- **`FaunaPass` (`#5715`):** `1920x1080` laptop **`0.1333 ms p50`**; `2560x1440` hero **`0.2907 ms p50`**; `hero-dense` **`0.1330 ms p50`** (`<= 0.45 ms` hero budget).
- **`CavesLightingPass` (`#5714`):** `sky_shafts_1440p` coalesced **`0.3825 ms p50`** (`halfRes=true` standalone `0.4329 ms`); `wall_mixed_1440p` `halfRes=true` **`0.6089 ms p50`** (full-screen `rgba16float` blend floor documented in `#5714`).

## 3. `found` Issues Filed

- **`#5837`** *(filed on `1d59114ce`, CLOSED in `#5840` / `#300`)* — `gpu.sky-flocks` opaque pass split (`1.681–1.956 ms p50`) eliminated (`meadow` `gpuSum p50` dropped `11.257 -> 9.640 ms`, `storm` `10.859 -> 9.466 ms`).
- **`#5838`** *(filed on `1d59114ce`, CLOSED in `#5850`)* — `storm-laptop-low` `gpuSum p50` dropped `8.077 -> 5.569 ms` (`<= 8.0 ms` PASS).
- **`#6013`** *(filed on `5ac3403a0`, unassigned)* — `pnpm --filter @arcward/tool-bench bench:logic` fails on 2 stale hardcoded `.wasm` count assertions (`packages/render/src/particles-and-wildlife.bench.ts:126` expects `29`, sees `30`; `packages/sim/src/movement-and-world.bench.ts:328` expects `23`, sees `24`).
- **`#6014`** *(filed on `5ac3403a0`, unassigned)* — `gpu.inscriptions` takes `1.521–2.031 ms p50` (up to `2.996 ms p95`) on default `1440p` High starts (now #2 GPU pass behind `gpu.terrain`).

## 4. Final Post-`#300` (`5ac3403a0`) Whole-Page Apple Metal 3 Results

Measured on `origin/main` `5ac3403a0` (`darwin-arm64`, headless Chromium, `apple · metal-3`, `isSoftwareAdapter: false`, unquantized WebGPU timestamps):

| Scenario | Settled Canvas | `gpu.frame` `p50 / p95` (ms) | `gpuSum` `p50 / p95` (ms) | `render.frame` `p50` (ms) | `sim.tick` `p50` (ms) | Page / WebGPU Errors |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| **Meadow High** | `2560×1440` | `7.830 / 11.446` | `9.640 / 14.537` | `1.546` | `0.191` | `0` (`dev` `/sw.js` MIME notice only) |
| **Storm High** | `2560×1440` | `8.533 / 11.806` | `9.466 / 13.966` | `1.573` | `0.142` | `0` |
| **Cave High** | `2560×1440` | `7.789 / 12.041` | `11.198 / 16.236` | `1.450` | `0.185` | `0` |
| **Small Ring Fauna** | `2560×1440` | `8.403 / 10.822` | `9.675 / 15.983` | `1.599` | `0.160` | `0` |
| **Meadow Laptop Low** | `2160×1350` | `5.189 / 7.024` | `5.928 / 8.597` | `1.036` | `0.086` | `0` |
| **Storm Laptop Low** | `2160×1350` | `4.222 / 8.065` | `5.569 / 10.055` | `1.088` | `0.083` | `0` |
| **Digging High (`Q` + 3 carves)** | `2560×1440` | `8.328 / 10.246` | `9.967 / 12.617` | `1.515` | `0.188` | `0` |
| **Sidekick High (`?flags=sidekick`)** | `2560×1440` | `8.580 / 10.780` | `9.625 / 12.260` | `1.536` | `0.187` | `0` |

## 5. Final Post-`#300` Isolated Metal 3 Passes (`packages/render`, `15/15` passed in `2.31 s`)

- **`HeroLandmarksPass`:** `1080p high` (`drawn=17`, `calls=6`): **`0.0668 ms p50` / `0.9708 ms p95`**
- **`FaunaPass`:** `1920×1080` laptop **`0.0780 ms p50`** (`drawn=171`); `2560×1440` hero **`0.0749 ms p50`** (`drawn=317`); `hero-dense` **`0.1112 ms p50`** (`<= 0.45 ms`)
- **`CavesLightingPass` (`#5714` / `#5889` / `#5956`):**
  - `sky_shafts_1440p` (`coalesced=false, halfRes=true`): **`0.3685 ms p50` / `0.3750 ms p95`**
  - `wall_mixed_1440p` (`coalesced=false, halfRes=true`): **`0.3313 ms p50` / `0.3367 ms p95`**
  - `sky_shafts_1440p` (`coalesced=true, halfRes=false`): **`0.5672 ms p50` / `0.5681 ms p95`**
  - `wall_mixed_1440p` (`coalesced=true, halfRes=false`): **`0.4928 ms p50` / `0.4972 ms p95`**

## 6. Live `bench:logic` + `/benchmarks` Snapshot Refresh & Verification

- Ran `pnpm --filter @arcward/tool-bench bench:logic -- --json ...`: captured live timings across all `18` benchmarked packages (`30/32` suites green; `2` stale hardcoded WASM-count assertions filed as `#6013`), e.g. `packages/detmath` `pow` `12.59x`, `packages/render` `inscriptions.glyphAtlas` `15.29x`, `packages/sim` `terminator batch-64` `32.64x`, `packages/worldgen` `alpine-fjord tile-L0` `176.91x`, `packages/audio` consolidated `16` WASMs (`8.82x` DSP in `#5877`).
- Regenerated [`docs/perf/public-benchmarks-snapshot.json`](../perf/public-benchmarks-snapshot.json) via `pnpm --filter @arcward/tool-bench export:public -- --logic-ledger ...`: **`47,700 B` raw / `8,548 B` gz**, **`28` GPU runs**, **`21` subsystems (`16/19 = 84.2%`)**, **`145` WASM modules** (`35` fixed-width `v128` SIMD, `137` zero-import, `585` initial pages = `36.56 MiB`, **`0` unbounded linear memories**).
- Exact-head `env -u CI ARCWARD_BROWSER_WORKERS=2 TURBO_FORCE=true pnpm check --strict` and `public-export.test.ts` recorded on PR `#5839`.
