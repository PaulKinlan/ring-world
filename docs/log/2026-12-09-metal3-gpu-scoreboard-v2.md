# Apple Metal 3 End-to-End Hardware GPU Scoreboard v2 (`origin/main@bee380d0`)

- **Date:** 2026-12-09
- **Tool / Model:** `[antigravity hydrogen-l-tf-high]` (`render-terrain`)
- **Branch:** `antigravity/docs-metal3-gpu-scoreboard-v2` (from `origin/main@bee380d0beda`)
- **Refs:** `#736`, `#2280` (follow-up to v1 scoreboard `docs/log/2026-12-09-m2-m6-metal3-scoreboard.md` at `3593c8d1`)
- **Scope:** Strictly `docs/log/2026-12-09-metal3-gpu-scoreboard-v2.md` (`0` code/test edits).

---

## 1. Reproducible Command & Hardware Metadata

Run serialized under the swarm `[gpu-lock]` FIFO via `@arcward/tool-bench`'s `runBenchmarks(...)` against Vite `/src/bench/runner.html`:

```bash
# Scratch harness calling tools/bench/src/runner.ts -> runBenchmarks(scenes, {
#   headless: true,
#   durationS: 3,
#   viewport: { width: 1920|2560, height: 1080|1440 },
#   chromeArgs: ['--enable-dawn-features=disable_timestamp_query_quantization'],
# })
node <scratch>/metal3-scoreboard-v2.mts
```

- **Commit / Branch:** `bee380d0beda` (`origin/main`)
- **Host / Browser:** `darwin-arm64`, headless Chrome for Testing `159.0.8154.6`
- **WebGPU Adapter:** `vendor: "apple"`, `architecture: "metal-3"`, `isSoftwareAdapter: false`, `timestamps: true` (`disable_timestamp_query_quantization` enabled)
- **GPU Timing Coverage (`gpuCoverage`):** `GpuTimer` samples `1` frame every `TIME_EVERY = 4` (`~25%` theoretical max), `MAX_SEGMENTS = 64`, `MAX_PASS_WRITES = 128` (`packages/render/src/device/gpu-timer.ts`). Across all 13 runs: **`0` WebGPU/page/console errors** and **`gpu.timer.skipped = 0`** everywhere.

---

## 2. Scene-Level Scoreboard (`TOTAL gpu.*`, `render.frame`, `gpuCoverage`)

### 2A. Bare `/` Presets (`great`, `small`, `bishop`) + M1 Fallback

| Scene ID | Preset & Query | Res / Quality | `firstFrame` (ms) | `TOTAL gpu.* p50` (ms) | `TOTAL gpu.* sum p95` (ms) | `render.frame` CPU `p50 / p95` (ms) | `render.interval` `p50 / p95` (ms) | `gpuCoverage` (`nz/segs`, `timed/frames`, `skipped`) | Errors |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: |
| `great-bare-laptop-1080p` | `great` bare `/` | `1920x1080` `low` | 1064.79 | **2.461** | 4.616 | 0.859 / 1.812 | 17.222 / 17.839 | `12/22`, `61/292` (`20.89%`), `0` | 0 |
| `great-bare-high-1080p` | `great` bare `/` | `1920x1080` `high` | 436.33 | **4.249** | 5.614 | 1.634 / 2.741 | 17.225 / 17.844 | `14/22`, `65/280` (`23.21%`), `0` | 0 |
| `small-bare-high-1080p` | `small` bare `/` | `1920x1080` `high` | 448.95 | **2.589** | 5.491 | 1.033 / 2.819 | 17.227 / 17.848 | `15/22`, `68/291` (`23.37%`), `0` | 0 |
| `bishop-bare-high-1080p` | `bishop` bare `/` | `1920x1080` `high` | 471.11 | **4.888** | 7.804 | 1.797 / 3.306 | 17.224 / 17.843 | `14/22`, `68/293` (`23.21%`), `0` | 0 |
| `great-no-atmo-hifi-1080p` | `great` `?flags=no-atmo-hifi` | `1920x1080` `high` | 458.73 | **6.144** | 10.052 | 1.701 / 2.819 | 17.224 / 17.843 | `13/21`, `68/291` (`23.37%`), `0` | 0 |
| `great-bare-hero-1440p` | `great` bare `/` | `2560x1440` `high` | 1128.81 | **6.833** | 9.329 | 1.774 / 2.990 | 17.229 / 17.853 | `14/22`, `67/290` (`23.10%`), `0` | 0 |
| `small-bare-hero-1440p` | `small` bare `/` | `2560x1440` `high` | 515.21 | **4.493** | 7.862 | 1.084 / 2.916 | 17.229 / 17.852 | `14/22`, `68/294` (`23.13%`), `0` | 0 |
| `bishop-bare-hero-1440p` | `bishop` bare `/` | `2560x1440` `high` | 461.73 | **6.129** | 7.920 | 1.836 / 3.185 | 17.227 / 17.848 | `15/22`, `68/291` (`23.37%`), `0` | 0 |

### 2B. Showcase & Flagged Scenes (`?flags=all`, 24-Flag Showcase Stack, Canyon Stress)

- **Note on `?flags=all`:** `parseFlags` (`packages/core/src/flags.ts`) registers `'all'` as a literal token rather than a wildcard expansion, so `?flags=all` boots the default 22 segments. The real combined M2–M6 showcase bundle is `SHOWCASE_TONIGHT_FLAGS` (`apps/web/src/flag-hub/presets.ts`, `24` flags: `render-hifi`, `atmo-hifi`, `models`, `craft`, `digging`, `audio-stings`, `audio-soundscape`, `fauna`, `ecology`, `weather`, `weather-precip`, `terminator-weather`, `underground-caves`, `caves-lighting`, `ring-thermals`, `transit`, `signal-cairns`, `echo-stones`, `world-markings`, `lore-decoder`, `building`, `gear`, `survival`, `system-space`).
- **`MAX_SEGMENTS = 64` verified (`#1577` resolved):** `great-showcase-all-*` registers **`39` GPU timer segments** and captures `gpu.resolve` + `gpu.post` cleanly with zero truncation.

| Scene ID | Preset & Flags | Res / Quality | `firstFrame` (ms) | `TOTAL gpu.* p50` (ms) | `TOTAL gpu.* sum p95` (ms) | `render.frame` CPU `p50 / p95` (ms) | `render.interval` `p50 / p95` (ms) | `gpuCoverage` (`nz/segs`, `timed/frames`, `skipped`) | Errors |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: |
| `great-flags-all-1080p` | `great` `?flags=all` (literal) | `1920x1080` `high` | 494.50 | **6.081** | 7.588 | 1.771 / 2.845 | 17.227 / 17.848 | `14/22`, `69/292` (`23.63%`), `0` | 0 |
| `great-showcase-all-1080p` | `great` 24-flag showcase `*` | `1920x1080` `high` | 445.16 | **4.360** | 5.994 | 0.143 `*` / 3.290 | 17.222 / 17.839 | `14/39`, `47/291` (`16.15%`, `n=25` post), `0` | 0 |
| `into-ground-flagged-1080p` | `ref-into-the-ground` + 10 flags `**` | `1920x1080` `high` | 697.03 | **6.317** | 7.604 | 1.722 / 4.821 | 17.229 / 17.853 | `13/30`, `66/290` (`22.76%`), `0` | 0 |
| `great-showcase-all-1440p` | `great` 24-flag showcase | `2560x1440` `high` | 563.80 | **5.815** | 6.877 | 1.837 / 2.989 | 17.234 / 17.862 | `14/39`, `66/288` (`22.92%`), `0` | 0 |
| `into-ground-flagged-1440p` | `ref-into-the-ground` + 10 flags `**` | `2560x1440` `high` | 494.75 | **7.332** | 8.502 | 1.766 / 4.617 | 17.227 / 17.848 | `14/30`, `67/291` (`23.02%`), `0` | 0 |

`*` In the 3s `1080p` 24-flag run, `applyFlagsStaggered` completed `render-post` dynamic import partway through (`gpu.tonemap` recorded `47` earlier samples; `gpu.post` recorded `25` settled samples; `great-showcase-all-1440p` had `66` settled samples vs `6` `tonemap` init samples).  
`**` 10-flag bundle: `atmo-hifi, caves-lighting, underground-caves, building, fauna, weather, weather-precip, echo-stones, models, digging`.

---

## 3. Per-Pass GPU Breakdown (`p50 / p95`, ms)

### 3A. Bare `/` Presets (`great` `low`/`high` & `small` / `bishop` `high`)

| GPU Pass (`gpu.*`) | `great` `1080p low` | `great` `1080p high` | `small` `1080p high` | `bishop` `1080p high` | `great` `1440p high` | `small` `1440p high` | `bishop` `1440p high` |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `gpu.terrain` *(incl. coalesced color)* | **0.891 / 1.666** | **1.318 / 1.469** | 0.535 / 1.046 | 1.610 / 2.321 | **1.992 / 2.571** | 1.092 / 1.694 | 2.017 / 2.110 |
| `gpu.prepass` | **0.380 / 0.666** | **0.755 / 0.848** | 0.308 / 0.905 | 0.855 / 1.096 | **1.016 / 1.305** | 0.465 / 0.692 | 0.985 / 1.064 |
| `gpu.resolve` | **0.362 / 0.571** | 0.475 / 0.640 | 0.364 / 0.546 | 0.456 / 0.636 | **0.950 / 1.256** | 0.810 / 1.409 | 0.579 / 0.931 |
| `gpu.post` | **0.299 / 0.507** | 0.357 / 0.630 | 0.339 / 0.738 | 0.424 / 0.687 | **0.686 / 1.161** | 0.679 / 1.576 | 0.499 / 0.738 |
| `gpu.water` | 0.147 / 0.254 | 0.390 / 0.540 | 0.169 / 0.368 | 0.471 / 0.849 | **0.628 / 1.048** | 0.211 / 0.413 | 0.538 / 0.613 |
| `gpu.reflections` | 0.027 / 0.028 | 0.318 / 0.485 | 0.146 / 0.260 | 0.350 / 0.530 | **0.526 / 0.620** | 0.127 / 0.181 | 0.582 / 0.685 |
| `gpu.clouds` | 0.168 / 0.253 | 0.282 / 0.495 | 0.288 / 0.457 | 0.329 / 0.486 | 0.401 / 0.605 | 0.372 / 0.689 | 0.307 / 0.370 |
| `gpu.contact-shadows` | 0.000 / 0.000 | 0.115 / 0.135 | 0.127 / 0.234 | 0.121 / 0.143 | 0.221 / 0.245 | 0.275 / 0.351 | 0.198 / 0.233 |
| `gpu.ambient` | 0.000 / 0.000 | 0.073 / 0.088 | 0.084 / 0.204 | 0.081 / 0.094 | 0.139 / 0.159 | 0.173 / 0.224 | 0.125 / 0.147 |
| `gpu.shadows` | 0.025 / 0.025 | 0.027 / 0.052 | 0.032 / 0.335 | 0.040 / 0.341 | 0.019 / 0.019 | 0.031 / 0.228 | 0.039 / 0.380 |
| `gpu.atmosphere-hifi` | 0.028 / 0.053 | 0.028 / 0.053 | 0.030 / 0.066 | 0.030 / 0.070 | 0.038 / 0.069 | 0.048 / 0.085 | 0.030 / 0.064 |
| `gpu.atmo-hifi-apply` | 0.028 / 0.053 | 0.028 / 0.053 | 0.029 / 0.083 | 0.028 / 0.053 | 0.028 / 0.053 | 0.028 / 0.054 | 0.028 / 0.053 |
| `gpu.hifi-sky` | 0.027 / 0.052 | 0.027 / 0.052 | 0.027 / 0.052 | 0.000 / 0.000 | 0.027 / 0.052 | 0.000 / 0.000 | 0.027 / 0.052 |
| `gpu.horizon-skirt` | 0.000 / 0.000 | 0.000 / 0.000 | 0.028 / 0.053 | 0.027 / 0.052 | 0.000 / 0.000 | 0.028 / 0.054 | 0.027 / 0.052 |
| `gpu.tonemap` *(init-only, `n=4..11`)* | 0.079 / 0.488 | 0.056 / 0.074 | 0.083 / 0.144 | 0.066 / 0.446 | 0.162 / 0.166 | 0.154 / 0.212 | 0.148 / 0.428 |
| **TOTAL `gpu.*` (`p50` / `sum p95`)** | **2.461 / 4.616** | **4.249 / 5.614** | **2.589 / 5.491** | **4.888 / 7.804** | **6.833 / 9.329** | **4.493 / 7.862** | **6.129 / 7.920** |

**M1 Fallback Comparison (`?flags=no-atmo-hifi`, `great 1080p high`):** `TOTAL gpu.* = 6.144 / 10.052 ms` (`gpu.water = 1.869 / 2.773`, `gpu.terrain = 1.521 / 2.560`, `gpu.prepass = 0.750 / 1.121`, `gpu.resolve = 0.395 / 0.536`, `gpu.reflections = 0.376 / 0.504`, `gpu.post = 0.351 / 0.585`, `gpu.clouds = 0.339 / 0.502`, `gpu.atmosphere = 0.186 / 0.738`, `gpu.contact-shadows = 0.134 / 0.260`, `gpu.ambient = 0.083 / 0.155`, `gpu.shadows = 0.027 / 0.052`, `gpu.sky = 0.027 / 0.052`). Default `atmo-hifi` bare `/` (`4.249 ms`) is **`1.895 ms` (`-30.8%`) faster** end-to-end than the legacy M1 path.

### 3B. Flagged & Showcase Runs (`p50 / p95`, ms)

| GPU Pass (`gpu.*`) | `great ?flags=all` (`1080p high`) | `great 24-flag` (`1080p high`, `n=25`) | `into-ground 10-flag` (`1080p high`) | `great 24-flag` (`1440p high`, `n=66`) | `into-ground 10-flag` (`1440p high`, `n=67`) |
| --- | ---: | ---: | ---: | ---: | ---: |
| `gpu.terrain` *(incl. coalesced color)* | 2.318 / 2.582 | 1.324 / 1.595 | **3.078 / 3.447** | 1.703 / 1.837 | **3.391 / 3.518** |
| `gpu.prepass` | 1.218 / 1.341 | 0.776 / 0.870 | **1.348 / 1.503** | 0.908 / 0.943 | **1.449 / 1.524** |
| `gpu.resolve` | 0.428 / 0.581 | 0.287 / 0.339 | 0.328 / 0.426 | 0.559 / 0.855 | 0.501 / 0.550 |
| `gpu.water` | 0.519 / 0.639 | 0.355 / 0.428 | 0.515 / 0.548 | 0.500 / 0.539 | 0.568 / 0.593 |
| `gpu.reflections` | 0.375 / 0.478 | 0.290 / 0.330 | 0.082 / 0.134 | 0.545 / 0.638 | 0.100 / 0.123 |
| `gpu.post` | 0.355 / 0.403 | 0.277 / 0.339 | 0.285 / 0.343 | 0.498 / 0.611 | 0.479 / 0.548 |
| `gpu.clouds` | 0.371 / 0.466 | 0.245 / 0.428 | 0.082 / 0.216 | 0.333 / 0.384 | 0.085 / 0.304 |
| `gpu.shadows` | 0.027 / 0.052 | 0.142 / 0.367 | 0.166 / 0.342 | 0.266 / 0.345 | 0.135 / 0.326 |
| `gpu.contact-shadows` | 0.163 / 0.197 | 0.119 / 0.126 | 0.120 / 0.227 | 0.197 / 0.233 | 0.195 / 0.369 |
| `gpu.ambient` | 0.103 / 0.128 | 0.080 / 0.085 | 0.162 / 0.182 | 0.124 / 0.147 | 0.249 / 0.312 |
| `gpu.atmosphere-hifi` | 0.052 / 0.076 | 0.027 / 0.040 | 0.027 / 0.044 | 0.027 / 0.052 | 0.027 / 0.051 |
| `gpu.atmo-hifi-apply` | 0.028 / 0.053 | 0.029 / 0.096 | 0.027 / 0.052 | 0.028 / 0.054 | 0.027 / 0.052 |
| `gpu.hifi-sky` | 0.027 / 0.052 | 0.000 / 0.000 | 0.000 / 0.000 | 0.027 / 0.052 | 0.027 / 0.052 |
| `gpu.horizon-skirt` | 0.000 / 0.000 | 0.028 / 0.053 | 0.000 / 0.000 | 0.000 / 0.000 | 0.000 / 0.000 |
| `gpu.tonemap` | 0.097 / 0.540 (`n=4`) | 0.381 / 0.898 (`n=47`) | 0.097 / 0.140 (`n=6`) | 0.100 / 0.187 (`n=6`) | 0.099 / 0.180 (`n=5`) |
| **TOTAL `gpu.*` (`p50` / `sum p95`)** | **6.081 / 7.588** | **4.360 / 5.994** | **6.317 / 7.604** | **5.815 / 6.877** | **7.332 / 8.502** |

### 3C. Coalescing & Dormant/Active Attribution for Individual Showcase Flags

In the live `apps/web` frame (`ColorPassCoalescer`), `sharedColorPass` followers (`trees`, `groundcover`, `micro-life`, `sky-delighters`, `waterfalls`, `fauna`, `building`, `echo-stones`, `models`, `signal-cairns`, `world-markings`, `inscriptions`) append into the already-open color pass and bill to `gpu.terrain` / `gpu.hifi-sky` (`0.000 ms` individually), while location/state-gated passes (`building` with 0 placed parts, `caves-lighting` outdoors, `digging` with 0 carves, `craft` unmounted, `system-space` below orbital departure) zero-draw skip cleanly. Active-geometry isolated Apple Metal 3 timings for each named showcase pass are captured in §4.

---

## 4. Before vs. After — Landed Metal 3 Optimizations

### 4A. End-to-End `great-noon-walk` Scoreboard Progression (`v1 3593c8d1` -> `v2 bee380d0`)

| Configuration & Metric | v1 (`3593c8d1`) | v2 (`bee380d0`) | Delta | Budget Status (`v2`) |
| --- | ---: | ---: | ---: | --- |
| `great` `1080p low` — `TOTAL gpu.* p50` | `2.812 ms` | **`2.461 ms`** | **`-12.5%`** | **PASS** (`< 8.0 ms`) |
| `great` `1080p low` — `gpu.prepass` | `0.621 ms` | **`0.380 ms`** | **`-38.8%`** | **PASS** (`<= 0.400 ms`) |
| `great` `1080p low` — `gpu.resolve + gpu.post` | `0.784 ms` | **`0.661 ms`** | **`-15.7%`** | **PASS** (`<= 0.700 ms`) |
| `great` `1080p high` — `TOTAL gpu.* p50` | `5.333 ms` | **`4.249 ms`** | **`-20.3%`** | **PASS** |
| `great` `1440p hero` — `TOTAL gpu.* p50` | `7.112 ms` | **`6.833 ms`** | **`-3.9%`** | **PASS** (`< 12.0 ms`) |
| `great` `1440p hero` — `gpu.prepass` | `1.801 ms` | **`1.016 ms`** | **`-43.6%`** | OVER (`> 0.400 ms`) |
| `great` `1440p hero` — `gpu.reflections` | `0.612 ms` | **`0.526 ms`** | **`-14.1%`** | Near `0.500 ms` |
| `great` `1440p hero` — `gpu.terrain` | `2.098 ms` | **`1.992 ms`** | **`-5.1%`** | **PASS** (`<= 2.200 ms`) |

### 4B. Per-Pass Landed Metal 3 Wins (Grounded in Committed `docs/log/*.md`)

| Pass / Component | Source Log (PR) | Benchmark / Scene | Before (ms) | After (ms) | Measured Delta |
| --- | --- | --- | ---: | ---: | ---: |
| `TerrainPass.prepass()` | `2026-12-09-perf-1632-terrain-prepass.md` (`#1781`) | `1080p high` (`noon-walk` / `into-nosurf`) | `1.455` / `1.366` | `0.782` / `0.574` | **`-46.3%` / `-58.0%`** (`terrain -11.2%` on `high-day-surf`) |
| `TerrainPass` color WGSL | `2026-12-09-perf-794-terrain-color-wgsl.md` (`#2177`) | `1080p surfaces:close+pp` / `1440p` ABBA | `1.224` / `1.150` | `1.114` / `1.081` | **`-9.0%` / `-6.0%`** (`0` `>1e-3` diffs) |
| `TerrainPass` steep-wall | `2026-12-09-perf-1579-terrain-steep-wall.md` (`#1615`) | `ref-into-the-ground` `1080p high` | `3.593` | `2.502` | **`-30.4%`** (`ref-under-the-plate -22.2%`) |
| `TerrainPass` + `GroundCover` | `2026-12-08-perf-736-terrain-groundcover-wgsl.md` (`#783`) | `1080p low` (`terrain` / `groundcover`) | `2.082` / `1.001` | `1.657` / `0.790` | **`-20.4%` / `-21.1%`** (bit-exact) |
| `TreesPass` (indexed impostors) | `2026-12-09-perf-736-trees-metal3.md` (`#2213`) | `1080p` / `1440p` prepass min (`color` min) | `0.2198` / `0.2311` | `0.1602` / `0.1863` | **`-27.0%` / `-19.3%`** (`color -6.7% / -6.1%`, bit-exact) |
| `GroundCoverPass` | `2026-12-09-perf-736-groundcover-metal3.md` | `1080p high` day color (`1440p` color) | `0.2014` (`0.3382`) | `0.1832` (`0.3157`) | **`-9.0%`** (`-6.6%` `1440p`, prepass `-7.1%`) |
| `ShadowsPass` (`shadowAt`) | `2026-12-09-perf-736-shadows-metal3.md` (`#2225`) | `1440p` / `1080p` fullscreen ABBA | `0.3246` / `0.1874` | `0.2718` / `0.1573` | **`-16.3%` / `-16.1%`** (`0` bitDiffs @ 1080p) |
| `ReflectionsPass` (phase 1 SSR + 0.5x wet) | `2026-12-08-perf-736-render-reflections-wgsl.md` + `-resolve.md` | `1440p hero` (`render-reflections.ts`) | `3.692` | `1.425` | **`-61.4% p50`** (laptop `0.831 -> 0.462`, `-44.4%`) |
| `ReflectionsPass` (`csResolveQuarter`) | `2026-12-09-perf-736-render-reflections-wgsl.md` (`#2226`) | `lake_low_1440p` / `lake_high_1440p` | `0.2120` / `0.3620` | `0.1649` / `0.3440` | **`-22.2%` / `-5.0%`** (`bitDiffs=0`) |
| `ModelPass` (macro + 3D noise gating) | `2026-12-09-metal3-models-audit.md` + `2026-12-09-perf-736-render-models-metal3.md` (`#2255`) | `render-models.ts` `1080p`; `pristine/none` prepass | `0.519`; `0.6808` | `0.207`; `0.1388` | **`-60.1%`**; **`-79.61%` / `4.90x`** (`lit -78.14% / 4.57x`) |
| `AtmosphereHifi` (`hifi-sky`) | `2026-12-09-perf-render-atmosphere-hifi-metal3.md` (`#2227`) | `1440p` `noon` / `dusk` / `night` ABBA | `0.1855`/`0.2419`/`0.3462` | `0.1606`/`0.2167`/`0.3138` | **`-13.4%` / `-10.4%` / `-9.4%`** (`bitDiffs=0`) |
| `BuildingPass` | `2026-12-09-perf-736-render-fauna-and-building-metal3.md` (`#2203`) | `1080p` / `1440p` lit + shadows ABBA | `0.3184` / `0.4024` | `0.2795` / `0.3540` | **`-10.35%` / `-11.35%`** (`bitDiffs=0` @ 540p) |
| `FaunaPass` | `2026-12-09-perf-736-render-fauna-and-building-metal3.md` (`#2203`) | `1080p` / `1440p` lit + shadows ABBA | `0.1613` / `0.2293` | `0.1411` / `0.1980` | **`-12.38%` / `-13.36%`** (`0` `>1e-3` diffs) |
| `CavesLightingPass` | `2026-12-09-metal3-caves-audit.md` (`#2072`) | `1440p` stress (8 shafts) / sparse net | `1.175` / `0.889` | `0.774` / `0.351` | **`-34.1%` / `-60.5%`** (`1080p -19.9% / -53.0%`) |
| `SkyPass` | `2026-12-09-perf-736-sky-pass-metal3.md` (`#2247`) | `great-eclipse` `1080p` / `1440p` ABBA | `0.074` / `0.129` | `0.072` / `0.125` | **`-3.1%` / `-3.2%`** (`0` bitDiffs) |
| `EchoStonesPass` | `2026-12-09-perf-736-echo-stones-metal3.md` (`#2228`) | `1080p` spread (`near`) | `0.0536` (`0.1713`) | `0.0498` (`0.1604`) | **`-7.2%`** (`-6.4%` near, `0` diffing ch) |
| `WeatherPass` (dust) | `2026-12-09-perf-736-render-caves-and-weather-metal3.md` (`#2236`) | `1080p` / `1440p` dust ABBA | `0.1317` / `0.2283` | `0.1291` / `0.2238` | **`-1.8%` min / `-2.0%` p50** (`0` bitDiffs) |
| `WaterPass` | `2026-12-09-perf-736-render-water-metal3.md` (`#2274`) | `river_low_1440p` / `1080p` (`lake_high`) | `0.1929` / `0.1952` | `0.1817` / `0.1864` | **`-5.8%` / `-4.5%`** (`lake_high -2.0%`) |
| `VegetationLook` | `2026-12-09-perf-736-vegetation-look-metal3.md` | `1440p` `shadeFoliage` 16x ABBA | `2.0169` | `1.7293` | **`-14.3%`** (`1080p -10.9%`) |
| `SurveyLensPass` | `2026-12-09-metal3-m3-m5-new-passes-audit.md` (`#1997`) | `1440p` `standard..script-decoder` | `0.2820..0.2892` | `0.2353..0.2409` | **`-14.8%..-18.6%` p50 (`-56..-59%` p95)** |
| `CloudsPass` | `2026-12-08-perf-736-render-clouds-metal3.md` | `12-flag high` (`1440p` excess over floor) | `2.13` (`1.056`) | `1.45–1.59` (`0.485`) | **`-31.9%`** (`-54.1%` net compute) |
| `MicroLifePass` | `2026-12-08-perf-736-micro-life-metal3.md` | `12-flag high` (`solo high day`) | `1.816` (`0.797`) | `0.433` (`0.029`) | **`-76.2%`** (`-96.4%` solo) |
| `DiggingPass` / `AmbientPass` | `2026-12-09-metal3-digging-ambient-audit.md` + `ambient.md` | `1080p HiFi+amb` `digging` / `1440p` amb p95 | `0.628` / `0.612` | `0.579` / `0.538` | **`-7.9%` / `-12.1%`** |
| `PostPass` | `2026-12-08-perf-736-render-post.md` | `render-post.ts` `hero 1440p` | `1.957` | `1.672` | **`-14.6%` p50** |

---

## 5. Top 5 Remaining Metal 3 Hotspots (Ranked by Measured GPU `p50` ms)

Ranked from our live `bee380d0` `1440p high` bare `/` (`great`: `6.833 ms`, `bishop`: `6.129 ms`), `1440p` 24-flag showcase (`5.815 ms`), and `ref-into-the-ground` canyon stress (`7.332 ms`) captures:

1. **`gpu.terrain` (Terrain + Coalesced Color Followers) — `1.992 / 2.571 ms` (`great 1440p bare`, `29.2%` of GPU frame), `2.017 ms` (`bishop 1440p`), `1.703 ms` (`great 1440p 24-flag`), `3.391 / 3.518 ms` (`into-ground 1440p`, > `2.200 ms` hero budget):**
   - Dominant pass in every scene; on steep canyon walls (`ref-into-the-ground`), surface triplanar/macro sampling + `shadowAt` still pushes `gpu.terrain` `54%` above `2.200 ms`.
2. **`gpu.prepass` (G-Buffer Normal / Roughness / Motion) — `1.016 / 1.305 ms` (`great 1440p bare`), `0.985 ms` (`bishop 1440p`), `0.908 ms` (`great 1440p 24-flag`), `1.449 / 1.524 ms` (`into-ground 1440p`):**
   - Laptop `1080p low` (`0.380 ms`) now clears the `0.400 ms` `GPU_PASS_BUDGETS_MS` target, but `1440p high` remains `2.27x–3.62x` over `0.400 ms`.
3. **`gpu.resolve` (Temporal Resolve & Upscale) — `0.950 / 1.256 ms` (`great 1440p bare`), `0.810 / 1.409 ms` (`small 1440p`), `0.579 ms` (`bishop 1440p`), `0.559 ms` (`great 1440p 24-flag`):**
   - Bandwidth-bound at native `2560x1440` (`~118 MB/frame` read+write; see `2026-12-09-metal3-post-resolve-audit.md`). Alone exceeds the combined `resolveAndPost` hero budget (`0.600 ms`).
4. **`gpu.post` (Bloom + Exposure + Tonemap) — `0.686 / 1.161 ms` (`great 1440p bare`), `0.679 / 1.576 ms` (`small 1440p`), `0.499 ms` (`bishop 1440p`), `0.498 ms` (`great 1440p 24-flag`):**
   - Combined `gpu.resolve + gpu.post` reaches **`1.636 ms`** (`great 1440p bare`) / **`1.057 ms`** (`great 1440p 24-flag`) vs `0.600 ms` hero budget.
5. **`gpu.water` (`0.628 / 1.048 ms` `great 1440p bare`, `0.568 ms` `into-ground 1440p`, `0.538 ms` `bishop 1440p`, `0.500 ms` `great 1440p 24-flag`) & closely trailing `gpu.reflections` (`0.526–0.582 ms` `1440p` bare / `0.545 ms` 24-flag vs `0.500 ms` budget):**
   - Note also the M1 fallback spike: disabling `atmo-hifi` (`?flags=no-atmo-hifi` at `1080p`) pushes `gpu.water` to **`1.869 / 2.773 ms`**, reinforcing keeping `atmo-hifi` default ON.
