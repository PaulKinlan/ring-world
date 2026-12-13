# M3 "The Living Ring" Exit Gate — Single-SHA Metal 3 & CPU Hardware Matrix (`#5581`, `Refs #4853`)

- **Date:** 2026-12-13
- **Tool / Model:** `[antigravity gemini-4-hydrogen]` (`render-taa`)
- **Branch:** `antigravity/perf-5581-m3-living-ring-hardware-matrix` (`PR #5624`)
- **Measured Single Commit SHA:** `9c34effe7` (`9c34effe73e238c5b026698eb6343c1815e27614`, synced with `origin/main` `2023c93b2`; zero code edits after lock)
- **Hardware & Environment:** `darwin-arm64` (Apple Silicon), WebGPU adapter **`apple · metal-3`** (`isSoftwareAdapter: false`, `timestamp-query: true`, `shader-f16: true`, unquantized Dawn timestamps), Chrome for Testing headless WebGPU, Node `v26.8.2`

---

## 1. Flag Groups & Tested Controls (`9c34effe7`)

Verified against `apps/web/src/skeleton/default-flags.ts` and live runtime inspection:

- **10 `living-ring` group flags (all High-start defaults, skipped by `q=low`):**
  - **8 M3 feature defaults:** `fauna`, `ecology`, `weather`, `weather-precip`, `weather-coupled`, `underground-caves`, `caves-lighting`, `season-look`
  - **2 non-M3 members in group `#5522`:** `hero-landmarks`, `habitat-lights`
- **Opt-in M3 extras (OFF on default `/`, `#5547`):** `migration-flocks`, `terminator-weather`, `overview-plants`, `year-scrub`, `arch-telescope`
- **Exact `lowStart` verification (`/r/amber-hollow?class=great&t=0.35&q=low`):** **`0 / 10`** `living-ring` flags active (`totalFlags: 49`, `sim.tick p50 = 0.028–0.029 ms` in laptop `?q=low` runs vs `0.111–0.180 ms` when High M3 defaults are active).

---

## 2. Paired Whole-Page Matrix (`1440p` High vs `?flags=no-living-ring` vs 8 M3 Flags OFF)

All runs below executed on commit `9c34effe7` at `2560×1440` (`deviceScaleFactor: 1`, `quality: 'high'`, `durationS: 5.5`, `fly` camera trajectory identical across arms within each scene):

| Scene & Trajectory | Arm (`?flags=...`) | Settled Res | `gpuSum` `p50 / p95` (ms) | `gpu.frame` `p50 / p95` (ms) | `render.frame` `p50` (ms) | `render.encode` `p50` (ms) | `sim.tick` `p50` (ms) | Key Pass Breakdown / Notes |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| **Meadow** (`/r/amber-hollow?class=great&t=0.35`, `ts0=1`, `u=350,141,512`, `h=138->135 m`) | High defaults | `2560×1440` | `9.495 / 14.229` | `7.899 / 9.554` | `1.235` | `1.116` | `0.174` | `terrain=2.607`, `hero-landmarks=1.773`, `water=0.260` |
| Meadow | `no-living-ring` | `2560×1440` | `9.037 / 14.183` | `7.718 / 9.405` | `1.149` | `1.026` | `0.029` | Removes landmarks+lights+M3 (`terrain=3.358`) |
| Meadow | `no-m3-8` *(8 M3 flags off)* | `2560×1440` | `10.120 / 14.197` | `8.416 / 9.562` | `1.231` | `1.111` | `0.028` | Keeps `hero-landmarks=1.838` |
| **Storm** (`/r/storm-span?class=small&t=0.35`, `ts0=1200`, `u=97,965`, `h=326 m`) | High defaults | `2560×1440` | **`12.819 / 19.713`** | `10.780 / 12.786` | `1.313` | `1.215` | `0.111` | **Exceeds `12.0 ms` hero budget** (`hero-landmarks=2.566`, `terrain=3.626`, `water=0.309`) — filed `#5716` |
| Storm | `no-living-ring` | `2560×1440` | `8.450 / 13.630` | `6.980 / 8.217` | `1.219` | `1.126` | `0.031` | Removes `hero-landmarks` (`-4.369 ms gpuSum p50`) |
| Storm | `no-m3-8` *(8 M3 flags off)* | `2560×1440` | `8.533 / 15.162` | `7.523 / 8.799` | `1.210` | `1.114` | `0.029` | Keeps `hero-landmarks=1.594` |
| **Cave** (`/r/amber-hollow?class=great&t=0.35`, mouth `#11`, `h=124->106 m`) | High defaults | `2560×1440` | `9.566 / 19.307` | `7.470 / 11.834` | `1.290` | `1.129` | `0.127` | HUD confirmed `Natural Caverns · Sheltered · Headlamp On · Sky 85%`; `hero-landmarks=1.626` |
| Cave | `no-living-ring` | `2560×1440` | `9.306 / 15.132` | `7.712 / 9.516` | `1.165` | `1.053` | `0.032` | Removes landmarks+lights+M3 (`terrain=3.882`) |
| Cave | `no-m3-8` *(8 M3 flags off)* | `2560×1440` | `9.228 / 17.463` | `6.716 / 9.058` | `1.231` | `1.114` | `0.032` | Keeps `hero-landmarks=1.419` |

*(Notes: on `meadow-1440p-default` only, Chromium logged 1 non-blocking `404` console error with `benchErrors: []` and `http404s: []`. All `storm` and `cave` arms recorded `0` errors across console/page/bench. Because High defaults coalesce `weather` and `caves-lighting` inside shared/terrain/water color passes unless standalone, isolated WebGPU pass timings in §5 isolate exact pass cost.)*

### Laptop `?q=low` Baseline (`1440×900 @ DPR 2` + `&q=low` on URL)

| Scene | Quality & Group Check | Settled Res | `gpuSum` `p50 / p95` (ms) | `gpu.frame` `p50 / p95` (ms) | `sim.tick` `p50` (ms) | Errors |
| --- | --- | --- | ---: | ---: | ---: | ---: |
| Meadow (`?q=low`) | `low` (`0` M3 passes active) | `1184×740` *(Meadow `1367×854`)* | **`5.587 / 9.464`** | `4.591 / 5.976` | `0.028` | `0` |
| Storm (`?q=low`) | `low` (`0` M3 passes active) | `1367×854` | **`6.365 / 13.710`** | `6.183 / 8.096` | `0.029` | `0` |

Both Laptop `?q=low` runs pass the `<= 8.0 ms` laptop median budget cleanly and confirm `lowStart` skips the `living-ring` group (`sim.tick` drops `~5x` to `0.028–0.029 ms`). *(Note: `?bench` runner `?q=low` must sit on the `address` query parameter, as `/src/bench/runner.html` does not forward `q=` from runner search into `targetLocation`.)*

---

## 3. Opt-in M3 Extras Measured Separately (`1440p` High, `9c34effe7`)

| Opt-in Feature | Scene & Camera | Control (`default`) `gpuSum` / `gpu.frame` p50 (ms) | With Opt-in `gpuSum` / `gpu.frame` p50 (ms) | Observed Delta / Dedicated Pass |
| --- | --- | ---: | ---: | --- |
| **`+migration-flocks`** | Meadow looking skyward (`look=[0.05..0.08, 0.22..0.28]`) | `9.050` / `7.118` | **`9.233` / `8.101`** | **`+0.183 ms`** `gpuSum` (`gpu.migration-flocks = 0.132 ms p50` dedicated pass) |
| **`+terminator-weather`** | Shadow edge (`/r/amber-hollow?class=great&t=0.73`) | `7.190` / `5.807` | **`9.417` / `7.885`** | **`+2.227 ms`** `gpuSum` (`terrain` `+0.627 ms`, `water` `+0.191 ms`; `sim.tick 0.167 -> 0.180 ms`) |
| **`+overview-plants`** | Small-ring arch view (`ts0=580, u=-76021, h=667`, `t=0.35`) | `7.556` / `6.303` | **`8.816` / `6.301`** | `+1.260 ms gpuSum`, `gpu.frame` flat `-0.002 ms` (`habitat-lights` `0.089 -> 0.141 ms`) |
| **`+overview-plants,year-scrub`** | Same small-ring arch view | `7.556` / `6.303` | **`6.761` / `5.410`** | Static idle dial adds `0` GPU pass overhead when not scrubbing |

---

## 4. Year-Scrub Through Winter (`season-look` vs `no-season-look`) + Arch Plants Cover

Tested `/r/amber-hollow?class=small&t=0.35` (`ts0=580, s=0, u=-76,021, h=670 m`, `look=[0.1, 0.32]`, `2560×1440` `high`) with `overview-plants,ecology,photo-mode,year-scrub,fly` comparing **`season-look`** vs **`no-season-look`** from Midsummer (`deg=225`, day 4 of 15) into Late Winter (`deg=90`, day 13 of 15, holding `5.8 s` for histogram flush):

| Arm | `gpuSum` `p50 / p95` (ms) | `gpu.frame` `p50 / p95` (ms) | `render.frame` `p50 / p95` (ms) | `gpu.fauna` `p50 / p95` (ms) | Active Visual & Pass Observations |
| --- | ---: | ---: | ---: | ---: | --- |
| **`season-look` ON** (`n=90`) | `7.511 / 15.707` | `7.510 / 11.104` | `1.381 / 1.710` | **`1.554 / 2.904`** | Leaves drop to bare winter branches, alpine mountains turn snow-covered, arch band shifts winter white-blue; **`gpu.fauna` misses `<= 0.45 ms` hero budget by `3.45x`** (filed `#5715`). |
| **`no-season-look`** (`n=74`) | `6.731 / 8.958` | `6.296 / 8.042` | `1.409 / 1.767` | **`1.409 / 1.842`** | **`gpu.fauna` misses `<= 0.45 ms` by `3.13x`** (`#5715`); visual inspection showed `year-scrub` **still** renders full bare branches and winter snow during dial preview because `year-scrub/render-bridge.ts` drives `Renderer.setSeasonLook` independently of `season-look` (filed `#5717`). |

Verification JPEGs saved in [`docs/log/2026-12-13-perf-5581-m3-living-ring-hardware-matrix/`](./2026-12-13-perf-5581-m3-living-ring-hardware-matrix/):
- [`meadow-high-default.jpg`](./2026-12-13-perf-5581-m3-living-ring-hardware-matrix/meadow-high-default.jpg) & [`meadow-laptop-low.jpg`](./2026-12-13-perf-5581-m3-living-ring-hardware-matrix/meadow-laptop-low.jpg)
- [`storm-high-default.jpg`](./2026-12-13-perf-5581-m3-living-ring-hardware-matrix/storm-high-default.jpg) & [`cave-high-default.jpg`](./2026-12-13-perf-5581-m3-living-ring-hardware-matrix/cave-high-default.jpg)
- [`summer-arch-season-look-on.jpg`](./2026-12-13-perf-5581-m3-living-ring-hardware-matrix/summer-arch-season-look-on.jpg), [`winter-arch-season-look-on.jpg`](./2026-12-13-perf-5581-m3-living-ring-hardware-matrix/winter-arch-season-look-on.jpg), & [`winter-arch-no-season-look.jpg`](./2026-12-13-perf-5581-m3-living-ring-hardware-matrix/winter-arch-no-season-look.jpg)

---

## 5. Isolated Pass Checks vs Plan §3 (`9c34effe7`, Apple Metal 3)

| Pass / Fixture | Resolution & State | `p50` (ms) | `p95` (ms) | `max` (ms) | Plan §3 Budget | Verdict |
| --- | --- | ---: | ---: | ---: | --- | --- |
| **`CavesLightingPass` (`sky_shafts_1440p`)** | `2560×1440`, `f16=true`, `4` shafts + `3` lights (`n=17` obs) | **`0.7232`** | `1.1171` | `1.1635` | `<= 0.35 ms` hero | **FAIL (`2.07x`) — `#5714`** |
| **`CavesLightingPass` (`wall_mixed_1440p`)** | `2560×1440`, `f16=true`, `1` shaft + `4` lights (`n=17` obs) | **`0.6111`** | `0.6111` | `0.6111` | `<= 0.35 ms` hero | **FAIL (`1.75x`) — `#5714`** |
| **`WeatherPass` (`weather_rain_storm_1440p`)** | `2560×1440`, `f16=true`, `rain 0.85`, `lastActive=true` | **`0.1717`** | `0.6015` | `0.6302` | within GPU budget | **PASS** |
| **`WeatherPass` (`weather_rain_storm_1080p`)** | `1920×1080`, `f16=true`, `rain 0.85`, `lastActive=true` | **`0.1978`** | `0.2568` | `0.2653` | within GPU budget | **PASS** |
| **`FaunaPass` (`fauna/pass.browser.test.ts`)** | `1920×1080` laptop (`f16=true`, `171` drawn, `11` calls, `n=16`) | **`0.1315`** | `0.1354` | `0.1354` | `< 0.15 ms` laptop | **PASS** (standalone fixture) |
| **`FaunaPass` (`fauna/pass.browser.test.ts`)** | `2560×1440` hero (`f16=true`, `317` drawn, `11` calls, `n=16`) | **`0.1738`** | `0.1920` | `0.1920` | `<= 0.45 ms` hero | **PASS** (standalone; fails whole-page `small` `#5715`) |

---

## 6. Missing Plan §3 CPU Measurements (`9c34effe7`, Node `v26.8.2`, `darwin-arm64`)

Measured on `9c34effe7` via Vite SSR against live `@arcward/sim` (`discoverSystems()` = all `23` systems on `amber-hollow` `great` with all M3 defaults enabled) and `@arcward/worldgen` (`EcologyGrid` `6008×10`, `32` species; `FaunaCatalog`):

| §3 CPU Gate | Method & Sample Count | `p50` | `p95` | `max` | Plan §3 Budget | Verdict |
| --- | --- | ---: | ---: | ---: | --- | --- |
| **Total simulation tick (`stepWorld`)** | Warm `600` ticks (`23` systems, M3 High defaults ON) | **`0.8766 ms`** | **`1.3795 ms`** | `1.7193 ms` | `<= 2.0 ms` | **PASS** *(live browser `sim.tick p50 = 0.111–0.174 ms`)* |
| Total tick (`+terminator-weather`) | Warm `600` ticks (`23` systems + `terminator-weather`) | **`0.8449 ms`** | **`1.3032 ms`** | `1.6181 ms` | `<= 2.0 ms` | **PASS** *(`weather-terminator` alone `0.0015 ms p50`)* |
| **Single `ecology` sample (`sampleEcologyInto`)** | Bilinear (`200`-call batches × `400`, `80,000` samples, `32` species) | **`0.0867 µs`** | **`0.1373 µs`** | `0.2273 µs` | `< 2 µs` | **PASS** *(nearest mode: `0.0640 µs p50` / `0.1044 µs p95`)* |
| **Fauna tile placement (`placeFaunaCell`)** | `240` cells (`512 m × 512 m`, `2,946` herds, `27,479` creatures) | **`0.0280 ms`** | **`0.0540 ms`** | `0.2644 ms` | `< 1.5 ms` | **PASS** |

*(Isolated Node per-system `p50` attribution on `simDefault`: `player = 1.0907 ms`, `fauna = 0.0674 ms`, `water = 0.0026 ms`, `ecology = 0.0010 ms`, `fly = 0.0004 ms`, `weather-terminator = 0.0002 ms`.)*

---

## 7. Open `found` Issues Filed from This Run

1. **`#5714`** — Isolated `CavesLightingPass` (`0.7232 ms sky_shafts_1440p` / `0.6111 ms wall_mixed_1440p`) exceeds `<= 0.35 ms` §3 hero budget.
2. **`#5715`** — Whole-page `gpu.fauna` reaches `1.409–1.554 ms p50` (`p95 2.904 ms`) at `1440p` on `amber-hollow?class=small` vs `<= 0.45 ms` §3 hero budget.
3. **`#5716`** — Storm `1440p` High exceeds `<= 12.0 ms` hero budget (`gpuSum p50 = 12.819 ms`, `p95 = 19.713 ms`) driven by `gpu.hero-landmarks` (`2.566 ms p50`), plus `p95 gpuSum` > `12.0 ms` across all 3 `1440p` High scenes.
4. **`#5717`** — `year-scrub` winter dial preview ignores `?flags=no-season-look`.
