# Apple Metal 3 End-to-End Hardware GPU Scoreboard v3 (`origin/main@4b186107`)

- **Date:** 2026-12-09
- **Tool / Model:** `[antigravity gemini-3.1-pro]` (`light`)
- **Branch:** `antigravity/perf-2280-metal3-gpu-scoreboard-v3` (from `origin/main@4b1861070e2a`)
- **Refs:** `#736`, `#2280` (apples-to-apples follow-up to Scoreboard v2 `docs/log/2026-12-09-metal3-gpu-scoreboard-v2.md` at `bee380d0`)
- **Scope:** Strictly `docs/log/2026-12-09-perf-2280-metal3-gpu-scoreboard-v3.md` (`0` code, test, or workflow edits).

---

## 1. Reproducible Command, Hardware & Feature Probe

Run serialized under the swarm `[gpu-lock]` FIFO via `@arcward/tool-bench`'s `runBenchmarks(...)` against Vite `/src/bench/runner.html`, keeping each scene's native `durationS` (`60` / `30`) intact while passing `{ durationS: 3 }` so `resolveBenchScene` scales camera keyframes to `3 s`:

```bash
# Scratch harness calling tools/bench/src/runner.ts -> runBenchmarks(scenes, {
#   headless: true,
#   durationS: 3,
#   viewport: { width: 1920|2560, height: 1080|1440 },
#   chromeArgs: ['--enable-dawn-features=disable_timestamp_query_quantization'],
# })
node <scratch>/metal3-scoreboard-v3.ts
```

- **Commit / Branch:** `4b1861070e2a` (`origin/main`, incorporating Wave 31 `#2459`, `#2460`, `#2462`, `#2463`, `#2464`, plus `#2465`, `#2467`, and earlier `#2351`, `#2364`, `#2365`, `#2366`, `#2386`, `#2388`, `#2438`, `#2450`)
- **Host / Browser:** `darwin-arm64`, headless Chrome for Testing `159.0.8154.6`
- **Adapter & Device Feature Probe (`high-performance` on `127.0.0.1`):**
  `{"vendor":"apple","architecture":"metal-3","adapterF16":true,"deviceF16":true,"deviceTs":true}` — **`shader-f16` and `timestamp-query` are both active on Apple Metal 3** (`#2386`).
- **GPU Timing Coverage (`gpuCoverage`):** Across all `12/12` runs: `isSoftwareAdapter: false`, `timestamps: true`, **`0` WebGPU/page/console errors**, and **`render:gpu.timer.skipped` absent / `0`** everywhere (`TIME_EVERY = 4` in `packages/render/src/device/gpu-timer.ts`).

---

## 2. Scene-Level Scoreboard (`TOTAL gpu.*`, `render.frame`, `gpuCoverage`)

### 2A. Bare `/` Presets (`great`, `small`, `bishop`) + M1 Fallback (`?flags=no-atmo-hifi`)

| Scene ID | Preset & Query | Res / Quality | `firstFrame` (ms) | `TOTAL gpu.* p50` (ms) | `TOTAL gpu.* sum p95` (ms) | `render.frame` CPU `p50 / p95` (ms) | `render.interval` `p50 / p95` (ms) | `gpuCoverage` (`nz/segs`, `timed/frames`, `skipped`) | Errors |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: |
| `great-bare-laptop-1080p` | `great` bare `/` | `1920x1080` `low` | 1079.91 | **2.779** | 5.408 | 1.030 / 2.215 | 17.217 / 17.829 | `12/22`, `69/300` (`23.00%`), `0` | 0 |
| `great-bare-high-1080p` | `great` bare `/` | `1920x1080` `high` | 495.99 | **4.568** | 6.397 | 1.669 / 2.824 | 17.222 / 17.838 | `14/22`, `68/293` (`23.21%`), `0` | 0 |
| `small-bare-high-1080p` | `small` bare `/` | `1920x1080` `high` | 721.19 | **2.619** | 4.386 | 0.965 / 2.620 | 17.229 / 17.853 | `15/22`, `67/290` (`23.10%`), `0` | 0 |
| `bishop-bare-high-1080p` | `bishop` bare `/` | `1920x1080` `high` | 882.39 | **4.615** | 6.493 | 1.724 / 3.443 | 17.227 / 17.848 | `15/22`, `65/284` (`22.89%`), `0` | 0 |
| `great-no-atmo-hifi-1080p` | `great` `?flags=no-atmo-hifi` | `1920x1080` `high` | 508.63 | **4.748** | 6.355 | 1.663 / 3.037 | 17.224 / 17.843 | `13/21`, `64/291` (`21.99%`), `0` | 0 |
| `great-bare-hero-1440p` | `great` bare `/` | `2560x1440` `high` | 1147.11 | **5.658** | 7.202 | 1.638 / 2.757 | 17.224 / 17.843 | `14/22`, `67/291` (`23.02%`), `0` | 0 |
| `small-bare-hero-1440p` | `small` bare `/` | `2560x1440` `high` | 462.50 | **3.198** | 5.013 | 0.915 / 2.682 | 17.224 / 17.843 | `15/22`, `68/293` (`23.21%`), `0` | 0 |
| `bishop-bare-hero-1440p` | `bishop` bare `/` | `2560x1440` `high` | 603.32 | **5.751** | 6.824 | 1.674 / 2.954 | 17.227 / 17.848 | `15/22`, `68/294` (`23.13%`), `0` | 0 |

### 2B. Showcase & Flagged Scenes (24-Flag Showcase Stack & Canyon Stress)

- **Showcase bundle:** `SHOWCASE_TONIGHT_FLAGS` (`apps/web/src/flag-hub/presets.ts`, `24` flags: `render-hifi`, `atmo-hifi`, `models`, `craft`, `digging`, `audio-stings`, `audio-soundscape`, `fauna`, `ecology`, `weather`, `weather-precip`, `terminator-weather`, `underground-caves`, `caves-lighting`, `ring-thermals`, `transit`, `signal-cairns`, `echo-stones`, `world-markings`, `lore-decoder`, `building`, `gear`, `survival`, `system-space`).
- **Canyon stress bundle (`10` flags):** `atmo-hifi`, `caves-lighting`, `underground-caves`, `building`, `fauna`, `weather`, `weather-precip`, `echo-stones`, `models`, `digging`.

| Scene ID | Preset & Flags | Res / Quality | `firstFrame` (ms) | `TOTAL gpu.* p50` (ms) | `TOTAL gpu.* sum p95` (ms) | `render.frame` CPU `p50 / p95` (ms) | `render.interval` `p50 / p95` (ms) | `gpuCoverage` (`nz/segs`, `timed/frames`, `skipped`) | Errors |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: |
| `great-showcase-all-1080p` | `great` 24-flag showcase `*` | `1920x1080` `high` | 493.88 | **4.384** | 7.205 | 0.201 `*` / 2.888 | 17.229 / 17.852 | `14/39`, `35/292` (`11.99%`, `n=35` post), `0` | 0 |
| `into-ground-flagged-1080p` | `ref-into-the-ground` + 10 flags | `1920x1080` `high` | 509.15 | **5.963** | 8.910 | 1.613 / 4.489 | 17.227 / 17.848 | `14/30`, `66/292` (`22.60%`), `0` | 0 |
| `great-showcase-all-1440p` | `great` 24-flag showcase | `2560x1440` `high` | 480.06 | **5.663** | 6.684 | 1.915 / 3.153 | 17.229 / 17.853 | `14/39`, `65/290` (`22.41%`), `0` | 0 |
| `into-ground-flagged-1440p` | `ref-into-the-ground` + 10 flags | `2560x1440` `high` | 759.68 | **8.667** | 12.724 | 1.642 / 4.803 | 17.231 / 17.856 | `14/30`, `56/260` (`21.54%`), `0` | 0 |

`*` As in v2, `applyFlagsStaggered` finished importing `render-post` partway through the 3 s `1080p` 24-flag run (`gpu.tonemap` recorded `37` early samples; settled `gpu.post` / `gpu.terrain` recorded `35` samples).

### 2C. Resource, Render Memory & Main-Thread Telemetry (`counts`, `main.loaf`)

`BenchCollector` (`apps/web/src/bench/collect.ts`) does not emit a browser JS heap metric; render buffer allocations and main-thread Long Animation Frame (`main.loaf`) telemetry observed in `counts` / `threads` are recorded below:

| Scene ID | `main:resource.bytes` | `render:mem.terrain` | `render:mem.trees` | `render:mem.ambient` | `render:mem.gpu.est` | `main.loaf` (`count` / `p50` ms) |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| `great-bare-laptop-1080p` | 3,109,000 | 13,249,536 | 54,525,952 | — | 528 | `0` |
| `great-bare-high-1080p` | 90,000 | 13,249,536 | 75,497,472 | 6,773,904 | 528 | `0` |
| `small-bare-high-1080p` | 2,528,499 | 13,249,536 | 75,497,472 | 6,773,904 | 528 | `0` |
| `bishop-bare-high-1080p` | 2,070,515 | 13,249,536 | 75,497,472 | 6,773,904 | 528 | `0` |
| `great-no-atmo-hifi-1080p` | 2,085,711 | 13,249,536 | 75,497,472 | 6,773,904 | 528 | `0` |
| `great-showcase-all-1080p` | 6,605,338 | 13,249,536 | 130,023,424 | 6,773,904 | 152,437,761 | `0` |
| `into-ground-flagged-1080p` | 5,963,841 | 13,249,536 | 150,994,944 | 6,773,904 | 528 | `0` |
| `great-bare-hero-1440p` | 3,030,251 | 13,249,536 | 75,497,472 | 11,980,944 | 528 | `0` |
| `small-bare-hero-1440p` | 2,087,286 | 13,249,536 | 75,497,472 | 11,980,944 | 528 | `0` |
| `bishop-bare-hero-1440p` | 2,070,515 | 13,249,536 | 75,497,472 | 11,980,944 | 528 | `0` |
| `great-showcase-all-1440p` | 6,738,438 | 13,249,536 | 75,497,472 | 11,980,944 | 528 | `1` / `50.135` |
| `into-ground-flagged-1440p` | 6,002,015 | 13,249,536 | 226,492,416 | 11,980,944 | 528 | `1` / `325.667` |

---

## 3. Per-Pass GPU Breakdown (`p50 / p95`, ms)

### 3A. Bare `/` Presets (`great` `low`/`high` & `small` / `bishop` `high`)

| GPU Pass (`gpu.*`) | `great` `1080p low` | `great` `1080p high` | `small` `1080p high` | `bishop` `1080p high` | `great` `1440p high` | `small` `1440p high` | `bishop` `1440p high` |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `gpu.terrain` *(incl. coalesced color)* | **0.888 / 1.550** | **1.588 / 2.369** | 0.668 / 0.995 | 1.719 / 2.295 | **1.733 / 2.208** | 0.688 / 1.065 | 1.898 / 2.035 |
| `gpu.prepass` | **0.438 / 0.737** | **0.898 / 1.212** | 0.342 / 0.610 | 0.905 / 1.102 | **0.936 / 1.157** | 0.377 / 0.623 | 0.983 / 1.020 |
| `gpu.resolve` | **0.431 / 0.656** | 0.376 / 0.525 | 0.365 / 0.579 | 0.336 / 0.500 | **0.565 / 0.747** | 0.494 / 0.762 | 0.519 / 0.588 |
| `gpu.water` | 0.183 / 0.620 | 0.436 / 0.593 | 0.135 / 0.200 | 0.405 / 0.548 | **0.555 / 0.723** | 0.173 / 0.214 | 0.532 / 0.593 |
| `gpu.post` | **0.397 / 0.709** | 0.343 / 0.427 | 0.365 / 0.484 | 0.320 / 0.428 | **0.550 / 0.636** | 0.546 / 0.691 | 0.494 / 0.548 |
| `gpu.reflections` | 0.027 / 0.052 | 0.304 / 0.367 | 0.090 / 0.108 | 0.325 / 0.428 | **0.538 / 0.639** | 0.122 / 0.136 | 0.555 / 0.641 |
| `gpu.clouds` | 0.219 / 0.353 | 0.309 / 0.425 | 0.311 / 0.518 | 0.253 / 0.344 | 0.360 / 0.469 | 0.352 / 0.534 | 0.306 / 0.344 |
| `gpu.ambient` | 0.000 / 0.000 | 0.087 / 0.144 | 0.088 / 0.177 | 0.078 / 0.106 | 0.124 / 0.194 | 0.116 / 0.166 | 0.124 / 0.192 |
| `gpu.contact-shadows` | 0.000 / 0.000 | 0.050 / 0.067 | 0.038 / 0.073 | 0.055 / 0.072 | 0.092 / 0.122 | 0.071 / 0.095 | 0.089 / 0.124 |
| `gpu.shadows` | 0.027 / 0.042 | 0.014 / 0.014 | 0.033 / 0.341 | 0.039 / 0.362 | 0.027 / 0.052 | 0.033 / 0.303 | 0.042 / 0.339 |
| `gpu.atmosphere-hifi` | 0.031 / 0.071 | 0.027 / 0.052 | 0.030 / 0.066 | 0.029 / 0.067 | 0.027 / 0.052 | 0.028 / 0.053 | 0.030 / 0.064 |
| `gpu.atmo-hifi-apply` | 0.028 / 0.054 | 0.028 / 0.053 | 0.028 / 0.054 | 0.028 / 0.053 | 0.028 / 0.053 | 0.028 / 0.054 | 0.028 / 0.053 |
| `gpu.hifi-sky` | 0.027 / 0.052 | 0.000 / 0.000 | 0.027 / 0.052 | 0.027 / 0.052 | 0.027 / 0.052 | 0.027 / 0.052 | 0.027 / 0.052 |
| `gpu.horizon-skirt` | 0.000 / 0.000 | 0.027 / 0.052 | 0.028 / 0.053 | 0.027 / 0.052 | 0.000 / 0.000 | 0.028 / 0.053 | 0.027 / 0.052 |
| `gpu.tonemap` *(init-only, `n=5`)* | 0.083 / 0.512 | 0.081 / 0.097 | 0.071 / 0.076 | 0.069 / 0.084 | 0.096 / 0.098 | 0.115 / 0.212 | 0.097 / 0.179 |
| **TOTAL `gpu.*` (`p50` / `sum p95`)** | **2.779 / 5.408** | **4.568 / 6.397** | **2.619 / 4.386** | **4.615 / 6.493** | **5.658 / 7.202** | **3.198 / 5.013** | **5.751 / 6.824** |

**M1 Fallback Comparison (`?flags=no-atmo-hifi`, `great 1080p high`):** `TOTAL gpu.* = 4.748 / 6.355 ms` (`gpu.terrain = 1.542 / 1.883`, `gpu.prepass = 0.910 / 1.269`, `gpu.water = 0.548 / 0.631`, `gpu.clouds = 0.424 / 0.498`, `gpu.post = 0.318 / 0.361`, `gpu.resolve = 0.316 / 0.392`, `gpu.reflections = 0.299 / 0.353`, `gpu.tonemap = 0.108 / 0.334 (n=8)`, `gpu.atmosphere = 0.088 / 0.325`, `gpu.ambient = 0.087 / 0.117`, `gpu.contact-shadows = 0.052 / 0.078`, `gpu.shadows = 0.029 / 0.062`, `gpu.sky = 0.027 / 0.052`).

### 3B. Flagged & Showcase Runs (`p50 / p95`, ms)

| GPU Pass (`gpu.*`) | `great 24-flag` (`1080p high`, `n=35`) | `into-ground 10-flag` (`1080p high`, `n=66`) | `great 24-flag` (`1440p high`, `n=65`) | `into-ground 10-flag` (`1440p high`, `n=56`) |
| --- | ---: | ---: | ---: | ---: |
| `gpu.terrain` *(incl. coalesced color)* | 1.368 / 2.091 | **2.879 / 3.793** | 1.646 / 1.756 | **4.231 / 5.125** |
| `gpu.prepass` | 0.804 / 1.032 | **1.226 / 1.532** | 0.909 / 0.946 | **1.525 / 2.177** |
| `gpu.water` | 0.390 / 0.708 | 0.465 / 0.660 | 0.510 / 0.549 | 0.671 / 1.038 |
| `gpu.resolve` | 0.331 / 0.445 | 0.331 / 0.448 | 0.545 / 0.640 | 0.599 / 0.788 |
| `gpu.post` | 0.339 / 0.765 | 0.307 / 0.431 | 0.533 / 0.593 | 0.591 / 1.071 |
| `gpu.reflections` | 0.381 / 0.519 | 0.101 / 0.176 | 0.495 / 0.612 | 0.149 / 0.256 |
| `gpu.clouds` | 0.305 / 0.481 | 0.087 / 0.140 | 0.336 / 0.428 | 0.112 / 0.325 |
| `gpu.shadows` | 0.207 / 0.445 | 0.179 / 0.865 | 0.251 / 0.345 | 0.138 / 0.823 |
| `gpu.ambient` | 0.073 / 0.151 | 0.196 / 0.329 | 0.123 / 0.210 | 0.360 / 0.563 |
| `gpu.contact-shadows` | 0.039 / 0.081 | 0.050 / 0.144 | 0.091 / 0.135 | 0.098 / 0.228 |
| `gpu.atmosphere-hifi` | 0.033 / 0.081 | 0.030 / 0.076 | 0.027 / 0.052 | 0.029 / 0.059 |
| `gpu.atmo-hifi-apply` | 0.028 / 0.053 | 0.027 / 0.052 | 0.028 / 0.053 | 0.028 / 0.052 |
| `gpu.hifi-sky` | 0.028 / 0.053 | 0.000 / 0.000 | 0.027 / 0.052 | 0.000 / 0.000 |
| `gpu.horizon-skirt` | 0.000 / 0.000 | 0.027 / 0.052 | 0.000 / 0.000 | 0.028 / 0.052 |
| `gpu.tonemap` *(init-only)* | 0.058 / 0.300 (`n=37`) | 0.058 / 0.212 (`n=6`) | 0.142 / 0.313 (`n=7`) | 0.108 / 0.167 (`n=8`) |
| **TOTAL `gpu.*` (`p50` / `sum p95`)** | **4.384 / 7.205** | **5.963 / 8.910** | **5.663 / 6.684** | **8.667 / 12.724** |

### 3C. Coalescing & Staggered-Import Notes

As in v2, `ColorPassCoalescer` merges `sharedColorPass` followers (`trees`, `groundcover`, `micro-life`, `sky-delighters`, `waterfalls`, `fauna`, `building`, `echo-stones`, `models`, `signal-cairns`, `world-markings`, `inscriptions`) into the open color pass (`gpu.terrain` / `gpu.hifi-sky`), so their individual segments report `0.000 ms` while `gpu.shadows` (`0.207–0.251 ms` in `great 24-flag`) and `render:mem.trees` (`130–226 MB` in `great 1080p` / `into-ground`) reflect active foliage/shadow workload.

---

## 4. Apples-to-Apples Scoreboard v2 (`bee380d0`) -> v3 (`4b186107`) Comparison

### 4A. End-to-End `TOTAL gpu.* p50` / `sum p95` Across All 12 Matching Scenes

| Scene ID | v2 `TOTAL p50 / sum p95` (`bee380d0`) | v3 `TOTAL p50 / sum p95` (`4b186107`) | `p50` Delta | `sum p95` Delta | Notes |
| --- | ---: | ---: | ---: | ---: | --- |
| `great-bare-laptop-1080p` | `2.461 / 4.616` | **`2.779 / 5.408`** | `+12.9%` | `+17.2%` | `prepass` `0.380 -> 0.438`, `post` `0.299 -> 0.397`, `resolve` `0.362 -> 0.431` |
| `great-bare-high-1080p` | `4.249 / 5.614` | **`4.568 / 6.397`** | `+7.5%` | `+13.9%` | `terrain` `1.318 -> 1.588` (`+20.5%`), `prepass` `+18.9%`; `resolve` `-20.8%` |
| `small-bare-high-1080p` | `2.589 / 5.491` | **`2.619 / 4.386`** | `+1.2%` | **`-20.1%`** | `contact-shadows -70.1%`, `reflections -38.4%`; `terrain +24.9%` (`0.535 -> 0.668`) |
| `bishop-bare-high-1080p` | `4.888 / 7.804` | **`4.615 / 6.493`** | **`-5.6%`** | **`-16.8%`** | `resolve -26.3%`, `post -24.5%`, `clouds -23.1%`, `contact-shadows -54.5%` |
| `great-no-atmo-hifi-1080p` | `6.144 / 10.052` | **`4.748 / 6.355`** | **`-22.7%`** | **`-36.8%`** | **`gpu.water` `1.869 -> 0.548 ms` (`-70.7%`)** (`#2364`); `atmosphere -52.7%` |
| `great-bare-hero-1440p` | `6.833 / 9.329` | **`5.658 / 7.202`** | **`-17.2%`** | **`-22.8%`** | **`resolve -40.5%`**, **`contact-shadows -58.4%`**, `post -19.8%`, `terrain -13.0%` |
| `small-bare-hero-1440p` | `4.493 / 7.862` | **`3.198 / 5.013`** | **`-28.8%`** | **`-36.2%`** | `terrain -37.0%`, `resolve -39.0%`, `contact-shadows -74.2%`, `ambient -32.9%` |
| `bishop-bare-hero-1440p` | `6.129 / 7.920` | **`5.751 / 6.824`** | **`-6.2%`** | **`-13.8%`** | `contact-shadows -55.1%`, `resolve -10.4%`, `terrain -5.9%`, `reflections -4.6%` |
| `great-showcase-all-1080p` | `4.360 / 5.994` | **`4.384 / 7.205`** | `+0.6%` | `+20.2%` | `contact-shadows -67.2%`, `shadows 0.142 -> 0.207`, `n=35` post (`37` tonemap) |
| `into-ground-flagged-1080p` | `6.317 / 7.604` | **`5.963 / 8.910`** | **`-5.6%`** | `+17.2%` | `terrain 3.078 -> 2.879 (-6.5%)`, `prepass -9.1%`, `contact-shadows -58.3%` |
| `great-showcase-all-1440p` | `5.815 / 6.877` | **`5.663 / 6.684`** | **`-2.6%`** | **`-2.8%`** | `contact-shadows -53.8%`, `reflections -9.2%`, `shadows -5.6%`, `terrain -3.3%` |
| `into-ground-flagged-1440p` | `7.332 / 8.502` | **`8.667 / 12.724`** | **`+18.2%`** | **`+49.7%`** | **`terrain 3.391 -> 4.231 (+24.8%)`**, `ambient +44.6%`, `1` `325.667 ms` `main.loaf` |

### 4B. Key Landed Improvements vs. Regressions Observed

- **All three `1440p high` bare `/` presets improved substantially (`-6.2%` to `-28.8%` `p50`, `-13.8%` to `-36.2%` `sum p95`):**
  - `gpu.resolve` (`#2366`): dropped **`-40.5%`** on `great 1440p hero` (`0.950 -> 0.565 ms`), **`-39.0%`** on `small 1440p hero` (`0.810 -> 0.494 ms`), and **`-20.8%` / `-26.3%`** on `great` / `bishop 1080p high`.
  - `gpu.contact-shadows` (`#2246` / `#2388`): dropped **`-49.7%` to `-74.2%`** across every `high` scene (e.g. `great 1440p` `0.221 -> 0.092 ms`, `small 1440p` `0.275 -> 0.071 ms`).
  - `gpu.post` (`#2351`): dropped **`-19.8%` `p50` / `-45.2%` `p95`** on `great 1440p hero` (`0.686 / 1.161 -> 0.550 / 0.636 ms`) and **`-19.6%` `p50`** on `small 1440p hero`.
  - `great-no-atmo-hifi-1080p` (`#2364` M1 water fix): `gpu.water` plunged **`-70.7%`** (`1.869 -> 0.548 ms`) and `gpu.atmosphere` dropped **`-52.7%`** (`0.186 -> 0.088 ms`), bringing `?flags=no-atmo-hifi` (`4.748 ms`) within `3.8%` of default `atmo-hifi` (`4.568 ms`).
- **Notable Regressions / Outliers Requiring Follow-Up:**
  - `into-ground-flagged-1440p`: `TOTAL gpu.* p50` regressed **`7.332 -> 8.667 ms` (`+18.2%`)** (`sum p95` `12.724 ms`, `+49.7%`), driven by `gpu.terrain` (`3.391 -> 4.231 ms`, `+24.8%`) and `gpu.ambient` (`0.249 -> 0.360 ms`, `+44.6%`), alongside `1` `325.667 ms` `main.loaf` and `render:mem.trees = 226.5 MB`.
  - `great-bare-laptop-1080p` (`1080p low`): `2.461 -> 2.779 ms` (`+12.9%`), pushing `gpu.prepass` (`0.380 -> 0.438 ms`) slightly above the `0.400 ms` `laptop` budget, while `great-bare-high-1080p` rose `4.249 -> 4.568 ms` (`+7.5%`, `gpu.terrain +20.5%`, `gpu.prepass +18.9%`).

---

## 5. Top 5 Remaining Metal 3 Bottlenecks vs. `GPU_PASS_BUDGETS_MS`

Ranked from `4b186107` live `1440p high` bare (`great`: `5.658 ms`, `bishop`: `5.751 ms`), `1440p` 24-flag showcase (`5.663 ms`), and `into-ground` canyon stress (`8.667 ms`), against `GPU_PASS_BUDGETS_MS` (`packages/core/src/budgets.ts`):

1. **`gpu.terrain` (Terrain + Coalesced Color Followers) — `1.733 / 2.208 ms` (`great 1440p`), `1.898 / 2.035 ms` (`bishop 1440p`), `1.646 / 1.756 ms` (`great 1440p 24-flag`), `4.231 / 5.125 ms` (`into-ground 1440p`, `1.92x` over `2.200 ms` `hero` budget):**
   - Dominant cost in all 12 scenes (`30.6%–48.8%` of total GPU time); `great` and `bishop` bare clear `2.200 ms`, while `into-ground` steep walls + coalesced flagged passes jumped `+24.8%` vs v2.
2. **`gpu.prepass` (G-Buffer Normal / Roughness / Motion) — `0.936 / 1.157 ms` (`great 1440p`), `0.983 / 1.020 ms` (`bishop 1440p`), `0.909 / 0.946 ms` (`great 1440p 24-flag`), `1.525 / 2.177 ms` (`into-ground 1440p`), and `0.438 / 0.737 ms` (`great 1080p low`):**
   - Exceeds the `0.400 ms` `GPU_PASS_BUDGETS_MS` line in both `hero` (`2.27x–3.81x` over) and `great 1080p low` (`+9.5%` over).
3. **`gpu.resolve` + `gpu.post` (Temporal Resolve, Bloom, Exposure & Tonemap) — `1.115 ms` (`great 1440p` = `0.565 + 0.550`), `1.040 ms` (`small 1440p` = `0.494 + 0.546`), `1.013 ms` (`bishop 1440p` = `0.519 + 0.494`), `1.078 ms` (`great 1440p 24-flag` = `0.545 + 0.533`), `1.190 ms` (`into-ground 1440p` = `0.599 + 0.591`), and `0.828 ms` (`great 1080p low` = `0.431 + 0.397`):**
   - Down **`-31.8%`** on `great 1440p` from v2 (`1.636 -> 1.115 ms`), yet combined `resolveAndPost` still sits at **`1.69x–1.98x`** the `0.600 ms` `hero` budget (`1.18x` the `0.700 ms` `laptop` budget on `great 1080p low`).
4. **`gpu.water` — `0.555 / 0.723 ms` (`great 1440p`), `0.532 / 0.593 ms` (`bishop 1440p`), `0.510 / 0.549 ms` (`great 1440p 24-flag`), `0.671 / 1.038 ms` (`into-ground 1440p`):**
   - Well within the `1.200 ms` `hero` and `0.600 ms` `laptop` (`0.183 ms`) budgets (and `#2364` eliminated the `no-atmo-hifi` `1.869 ms` spike), making `gpu.water` the #4 individual pass by raw `1440p` `p50`.
5. **`gpu.reflections` — `0.538 / 0.639 ms` (`great 1440p`), `0.555 / 0.641 ms` (`bishop 1440p`), `0.495 / 0.612 ms` (`great 1440p 24-flag`):**
   - Sits right at/above the `0.500 ms` `hero.sceneCopyAndReflections` budget (`1.07x–1.11x` on `great` / `bishop` bare `1440p`); Phase 2/3 Metal 3 specialization and `f16` work targeting `ReflectionsPass` directly addresses this ceiling.
