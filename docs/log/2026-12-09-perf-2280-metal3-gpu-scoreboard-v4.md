# Apple Metal 3 End-to-End Hardware GPU Scoreboard v4 (`origin/main@c2439291`)

- **Date:** 2026-12-09
- **Tool / Model:** `[antigravity gemini-pro-next]` (`render-taa` swarm worker)
- **Branch:** `antigravity/perf-2280-metal3-gpu-scoreboard-v4` (from `origin/main@c243929176c0`)
- **Refs:** `#736`, `#2280` (apples-to-apples progression from Scoreboard v1 `3593c8d1`, v2 `bee380d0`, and v3 `4b186107`)
- **Scope:** Strictly `docs/log/2026-12-09-perf-2280-metal3-gpu-scoreboard-v4.md` (`0` code, test, or workflow edits).

---

## 1. Reproducible Command, Hardware & Phase-3 Landings Covered

Run serialized under the swarm `[gpu-lock]` FIFO via `@arcward/tool-bench`'s `runBenchmarks(...)` against Vite `/src/bench/runner.html`, using `{ durationS: 3 }` with unquantized Apple Metal 3 hardware timestamps:

```bash
# Scratch harness calling tools/bench/src/runner.ts -> runBenchmarks(scenes, {
#   headless: true,
#   durationS: 3,
#   viewport: { width: 1920|2560, height: 1080|1440 },
#   chromeArgs: ['--enable-dawn-features=disable_timestamp_query_quantization'],
# })
node --experimental-strip-types <scratch>/metal3-scoreboard-v4.ts
```

- **Commit / Branch:** `c243929176c0` (`origin/main`), capturing all Phase 3 Apple Metal 3 `shader-f16` & specialization passes now live on `main` since v3 (`4b186107`), including `#2671` (`TerrainPass`), `#2731` (`WaterPass`), `#2732` (`SunShaftsPass`), `#2690` (`AtmospherePass`), `#2689` (`PrepassPass`), `#2677` (`WaterfallsPass`), `#2675` (`TreesPass`), `#2622` (`CloudsPass`), `#2620` (`ContactShadowPass`), `#2591` (`SkyPass`), `#2590` (`AtmosphereHifiPass`), `#2589` (`AmbientPass`), `#2588` (`ResolvePass`), `#2549` (`PostPass`), `#2548` (`ReflectionsPass`), `#2550` (`SkyDelightersPass`), `#2537` (`DiggingPass`), plus visual feature landings `#2456` (`5.2 km` forest impostors), `#2502` (biome micro-dressing), and `#2596` (procedural cliff strata, fracture crevices & alpine sastrugi).
- **Host / Browser:** `darwin-arm64`, headless Chrome for Testing `159.0.8154.6`
- **WebGPU Adapter:** `vendor: "apple"`, `architecture: "metal-3"`, `isSoftwareAdapter: false`, `gpuMode: "hardware"`, `timestamps: true` (`disable_timestamp_query_quantization`).
- **Coverage & Reliability:** Across all `9/9` scenes: **`0` WebGPU/page/console errors**, **`render:gpu.timer.skipped = 0`** everywhere, and **`24.7%–25.0%`** GPU frame sampling coverage (exact `1 / TIME_EVERY` ceiling at `TIME_EVERY = 4`). Steady-state `TOTAL gpu.*` excludes early-boot `gpu.tonemap` frames captured before staggered `render-post` import replaces tonemap with `gpu.post`.

---

## 2. Scene-Level Scoreboard (`TOTAL gpu.*`, `render.frame`, Coverage)

Covers the 4 core tracking views (`laptop_1080p` = `great-bare-laptop-1080p`, `bare_land_1440p` = `great-bare-hero-1440p`, `coastal_1440p` = `coastal-1440p`, `into_ground_1440p` = `into-ground-bare-1440p`) alongside direct apples-to-apples v2/v3 continuity scenes:

| Scene ID | Preset & Flags | Res / Quality | `firstFrame` (ms) | `TOTAL gpu.* p50` (ms) | `TOTAL gpu.* sum p95` (ms) | `render.frame` CPU `p50 / p95` (ms) | `render.interval` `p50 / p95` (ms) | Coverage (`nz/segs`, `timed/frames`, `skipped`) | Errors |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: |
| `great-bare-laptop-1080p` (`laptop_1080p`) | `great` bare `/` | `1920x1080` `low` | 1278.88 | **1.967** | 2.726 | 1.152 / 2.169 | 17.217 / 17.829 | `11/22`, `74/298` (`24.8%`), `0` | 0 |
| `great-bare-high-1080p` | `great` bare `/` | `1920x1080` `high` | 426.67 | **4.371** | 6.341 | 1.887 / 2.938 | 17.224 / 17.843 | `14/22`, `74/296` (`25.0%`), `0` | 0 |
| `great-bare-hero-1440p` (`bare_land_1440p`) | `great` bare `/` | `2560x1440` `high` | 1134.88 | **5.066** | 6.805 | 1.886 / 3.129 | 17.222 / 17.838 | `14/22`, `74/297` (`24.9%`), `0` | 0 |
| `small-bare-hero-1440p` | `small` bare `/` | `2560x1440` `high` | 530.85 | **3.404** | 5.795 | 1.178 / 2.798 | 17.219 / 17.834 | `14/22`, `74/299` (`24.7%`), `0` | 0 |
| `bishop-bare-hero-1440p` | `bishop` bare `/` | `2560x1440` `high` | 714.51 | **5.181** | 6.226 | 2.033 / 3.646 | 17.222 / 17.838 | `14/22`, `73/296` (`24.7%`), `0` | 0 |
| `coastal-1440p` (`coastal_1440p`) | `tidewater-basin` (`bishop` bare `/`) | `2560x1440` `high` | 677.86 | **6.418** | 9.059 | 2.058 / 4.896 | 17.235 / 17.865 | `13/22`, `67/270` (`24.8%`), `0` | 0 |
| `into-ground-bare-1440p` (`into_ground_1440p`) | `ref-into-the-ground` (`digging`) | `2560x1440` `high` | 952.17 | **8.769** | 10.936 | 1.884 / 4.711 | 17.236 / 17.867 | `14/23`, `72/290` (`24.8%`), `0` | 0 |
| `into-ground-flagged-1440p` | `ref-into-the-ground` + 10 flags `*` | `2560x1440` `high` | 748.94 | **8.803** | 11.297 | 1.792 / 4.992 | 17.230 / 17.855 | `14/30`, `67/270` (`24.8%`), `0` | 0 |
| `great-showcase-all-1440p` | `great` 24-flag showcase `**` | `2560x1440` `high` | 515.49 | **5.010** | 6.411 | 1.841 / 2.977 | 17.227 / 17.848 | `14/39`, `73/294` (`24.8%`), `0` | 0 |

`*` 10-flag canyon stress bundle matching v2/v3 (`atmo-hifi, caves-lighting, underground-caves, building, fauna, weather, weather-precip, echo-stones, models, digging`; `gpu.post n=42`, early-boot `gpu.tonemap n=25` excluded from steady-state total).  
`**` 24-flag `SHOWCASE_TONIGHT_FLAGS` bundle matching v2/v3 (`gpu.post n=55`, early-boot `gpu.tonemap n=18` excluded from steady-state total).

---

## 3. Per-Pass GPU Breakdown (`p50 / p95`, ms)

### 3A. Core Tracking Views (`laptop_1080p`, `bare_land_1440p`, `coastal_1440p`, `into_ground_1440p`)

| GPU Pass (`gpu.*`) | `laptop_1080p` (`1080p low`) | `great` (`1080p high`) | `bare_land_1440p` (`great 1440p`) | `coastal_1440p` (`tidewater 1440p`) | `into_ground_1440p` (`bare 1440p`) |
| --- | ---: | ---: | ---: | ---: | ---: |
| `gpu.terrain` *(incl. coalesced color)* | **0.564 / 0.786** | **1.244 / 1.643** | **1.231 / 1.616** | **2.361 / 2.965** | **4.611 / 4.794** |
| `gpu.prepass` | **0.401 / 0.541** | **1.134 / 1.453** | **1.124 / 1.495** | **1.485 / 1.816** | **1.869 / 2.142** |
| `gpu.water` | 0.136 / 0.233 | 0.465 / 0.783 | **0.595 / 0.829** | **0.618 / 0.852** | **0.571 / 0.594** |
| `gpu.resolve` | 0.319 / 0.428 | 0.354 / 0.588 | **0.543 / 0.730** | **0.496 / 0.550** | **0.490 / 0.575** |
| `gpu.reflections` | 0.000 / 0.000 | 0.338 / 0.399 | **0.483 / 0.548** | 0.241 / 0.471 | 0.164 / 0.233 |
| `gpu.post` | 0.261 / 0.319 | 0.276 / 0.631 | **0.419 / 0.515** | **0.397 / 0.433** | **0.385 / 0.538** |
| `gpu.clouds` | 0.177 / 0.229 | 0.325 / 0.433 | 0.371 / 0.563 | 0.254 / 0.470 | 0.089 / 0.268 |
| `gpu.ambient` | 0.000 / 0.000 | 0.079 / 0.108 | 0.112 / 0.183 | 0.204 / 0.320 | 0.241 / 0.329 |
| `gpu.contact-shadows` | 0.000 / 0.000 | 0.044 / 0.089 | 0.084 / 0.146 | 0.194 / 0.770 | 0.086 / 0.337 |
| `gpu.shadows` | 0.027 / 0.042 | 0.027 / 0.052 | 0.021 / 0.021 | 0.113 / 0.307 | 0.175 / 0.924 |
| `gpu.atmosphere-hifi` | 0.027 / 0.042 | 0.030 / 0.057 | 0.028 / 0.054 | 0.028 / 0.053 | 0.034 / 0.098 |
| `gpu.atmo-hifi-apply` | 0.028 / 0.054 | 0.028 / 0.053 | 0.028 / 0.053 | 0.027 / 0.052 | 0.027 / 0.052 |
| `gpu.hifi-sky` / `gpu.horizon-skirt` | 0.027 / 0.052 | 0.027 / 0.052 | 0.027 / 0.052 | 0.000 / 0.000 | 0.027 / 0.052 |
| `gpu.tonemap` *(early-boot only, `n=5..7`)* | 0.060 / 0.084 | 0.083 / 0.339 | 0.080 / 0.144 | 0.093 / 0.566 | 0.160 / 0.391 |
| **TOTAL steady `gpu.*` (`p50` / `sum p95`)** | **1.967 / 2.726** | **4.371 / 6.341** | **5.066 / 6.805** | **6.418 / 9.059** | **8.769 / 10.936** |

### 3B. Additional `1440p` Continuity & Flagged Showcase Views (`p50 / p95`, ms)

| GPU Pass (`gpu.*`) | `small-bare-hero-1440p` | `bishop-bare-hero-1440p` | `great-showcase-all-1440p` (`24-flag`) | `into-ground-flagged-1440p` (`10-flag`) |
| --- | ---: | ---: | ---: | ---: |
| `gpu.terrain` *(incl. coalesced color)* | **0.747 / 1.011** | **1.440 / 1.500** | **1.137 / 1.189** | **4.615 / 5.563** |
| `gpu.prepass` | 0.414 / 0.786 | **1.145 / 1.191** | **1.041 / 1.100** | **1.814 / 1.867** |
| `gpu.water` | 0.224 / 0.609 | **0.541 / 0.614** | **0.534 / 0.630** | **0.579 / 0.642** |
| `gpu.resolve` | **0.605 / 0.823** | 0.488 / 0.587 | **0.538 / 0.783** | 0.528 / 0.872 |
| `gpu.reflections` | 0.156 / 0.270 | **0.530 / 0.589** | 0.474 / 0.540 | 0.169 / 0.303 |
| `gpu.post` | 0.468 / 0.636 | 0.411 / 0.579 | 0.450 / 0.765 | 0.464 / 0.640 |
| `gpu.clouds` | 0.423 / 0.652 | 0.310 / 0.364 | 0.337 / 0.606 | 0.088 / 0.318 |
| `gpu.shadows` | 0.033 / 0.335 | 0.039 / 0.328 | 0.230 / 0.349 | 0.140 / 0.332 |
| `gpu.ambient` | 0.157 / 0.250 | 0.105 / 0.175 | 0.105 / 0.177 | 0.236 / 0.401 |
| `gpu.contact-shadows` | 0.090 / 0.240 | 0.088 / 0.132 | 0.081 / 0.131 | 0.086 / 0.200 |
| `gpu.atmosphere-hifi` + `apply` + `sky/skirt` | 0.087 / 0.183 | 0.084 / 0.167 | 0.083 / 0.141 | 0.084 / 0.159 |
| **TOTAL steady `gpu.*` (`p50` / `sum p95`)** | **3.404 / 5.795** | **5.181 / 6.226** | **5.010 / 6.411** | **8.803 / 11.297** |

---

## 4. Cumulative Frame-Time Progression (`v1 -> v2 -> v3 -> v4`)

| Scene / Metric (`TOTAL gpu.* p50`, ms) | v1 (`3593c8d1`) | v2 (`bee380d0`) | v3 (`4b186107`) | **v4 (`c2439291`)** | Delta (`v4 vs v3`) | Cumulative (`v4 vs v1/v2`) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `great-bare-laptop-1080p` (`laptop_1080p`) | `2.812` | `2.461` | `2.779` | **`1.967`** | **`-29.2%`** | **`-30.1%` vs v1** (`-20.1%` vs v2) |
| `great-bare-high-1080p` | `5.333` | `4.249` | `4.568` | **`4.371`** | **`-4.3%`** | **`-18.0%` vs v1** (`+2.9%` vs v2) |
| `great-bare-hero-1440p` (`bare_land_1440p`) | `7.112` | `6.833` | `5.658` | **`5.066`** | **`-10.5%`** | **`-28.8%` vs v1** (`-25.9%` vs v2) |
| `bishop-bare-hero-1440p` | — | `6.129` | `5.751` | **`5.181`** | **`-9.9%`** | **`-15.5%` vs v2** |
| `small-bare-hero-1440p` | — | `4.493` | `3.198` | **`3.404`** | `+6.4%` | **`-24.2%` vs v2** |
| `great-showcase-all-1440p` (`24-flag`) | — | `5.815` | `5.663` | **`5.010`** | **`-11.5%`** | **`-13.8%` vs v2** |
| `into-ground-flagged-1440p` (`10-flag`) | — | `7.332` | `8.667` | **`8.803`** | `+1.6%` | `+20.1%` vs v2 *(see below)* |

### Key Per-Pass Wins Verified End-to-End (`v3 -> v4`)
- **`gpu.terrain` (`#2671` `shader-f16` + unified dominant triplanar):** dropped **`-29.0%`** on `great 1440p` (`1.733 -> 1.231 ms`, **`-41.3%`** vs v1 `2.098 ms`), **`-36.5%`** on `great 1080p low` (`0.888 -> 0.564 ms`), **`-30.9%`** on `great 1440p 24-flag` (`1.646 -> 1.137 ms`), and **`-24.1%`** on `bishop 1440p` (`1.898 -> 1.440 ms`).
- **`gpu.post` (`#2549` Phase-3 `f16` bloom & specialized tonemap):** dropped **`-23.8%`** on `great 1440p` (`0.550 -> 0.419 ms`, **`-38.9%`** vs v2 `0.686 ms`), **`-34.3%`** on `great 1080p low` (`0.397 -> 0.261 ms`), and **`-21.5%`** on `into-ground-flagged-1440p` (`0.591 -> 0.464 ms`). Combined `gpu.resolve + gpu.post` is now **sub-1.0 ms at native `1440p`** (`0.962 ms` `great`, `0.899 ms` `bishop`, `0.893 ms` `coastal`, `0.875 ms` `into-ground-bare`) and **`0.580 ms`** at `1080p low` (well under `0.700 ms` laptop budget!).
- **`gpu.ambient` (`#2589` 4-tap depth bursts + `(16,8)` vec4 bilateral):** completely erased the v3 `+44.6%` `into-ground` regression (`0.360 -> 0.236 ms`, **`-34.4%`**, faster than v2's `0.249 ms`!).
- **`gpu.reflections` (`#2548` SSR `f16` + Hi-Z gather):** dropped below the `0.500 ms` `hero` budget on both `great 1440p` (`0.538 -> 0.483 ms`, `-10.2%`) and `great 1440p 24-flag` (`0.495 -> 0.474 ms`).
- **`gpu.water` (`#2731` Phase-3 `f16`):** dropped **`-25.7%`** at `1080p low` (`0.183 -> 0.136 ms`) and **`-13.7%`** on `into-ground-flagged-1440p` (`0.671 -> 0.579 ms`).

### Key Regressions / Feature-Cost Drivers Surfaced by v4
- **Steep-Cliff / Dense-Forest Growth on `into-ground` & `prepass`:** `into-ground-bare-1440p` (`4.611 ms` `gpu.terrain`, `1.869 ms` `gpu.prepass`) matches `into-ground-flagged-1440p` (`4.615 ms` / `1.814 ms`) within `0.05 ms`, proving the entire `8.77 ms` cost lives in **core bare `/` passes** rather than the 10 showcase flags. Two visual features landed between v3 and v4 drive this:
  1. **`#2596` (procedural cliff strata, fracture crevices, talus scree & alpine sastrugi in `TerrainPass`):** activates heavily on `ref-into-the-ground`'s `+315 m` steep rock wall and `coastal-1440p`'s steep coastal bluffs (`2.361 ms`), while flat `great-bare-hero-1440p` saw `-29.0%` from `#2671`.
  2. **`#2456` (`5.2 km` forest impostor draw distance in `TreePass`) + `#2502` (near-field micro-dressing in `GroundCoverPass`):** increased `gpu.prepass` across every `high` forested scene (`great 1440p` `0.936 -> 1.124 ms`, `bishop 1440p` `0.983 -> 1.145 ms`, `into-ground 1440p` `1.525 -> 1.814 ms`) and contributed coalesced foliage shading inside `gpu.terrain`.

---

## 5. NEW Top-5 GPU Passes Remaining on `origin/main` (`c2439291`, `1440p high`)

Ranked by measured `2560x1440 high` `p50` ms across `bare_land_1440p` (`5.066 ms`), `coastal_1440p` (`6.418 ms`), `into_ground_1440p` (`8.769 ms`), `bishop` (`5.181 ms`), and `great-showcase-24` (`5.010 ms`):

| Rank | GPU Pass | `bare_land` (`great`) | `coastal` (`tidewater`) | `into_ground` (bare / 10-flag) | `bishop` / `24-flag` | Budget Status & Highest-Leverage Next Optimization |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| **#1** | **`gpu.terrain`** *(incl. coalesced `trees` + `groundcover`)* | `1.231 ms` | **`2.361 ms`** | **`4.611 / 4.615 ms`** | `1.440 / 1.137 ms` | **PASS** on `great`/`bishop`/`24-flag` (`<= 2.20 ms`), **OVER (`2.10x`) on `into_ground` & (`1.07x`) on `coastal`.** Target `#2596` steep-cliff strata/crevice `f16` + distance-LOD gating & `#2456` `5.2 km` tree impostor overdraw/fragment cost. |
| **#2** | **`gpu.prepass`** *(opaque G-buffer + `waterSurface`)* | **`1.124 ms`** | **`1.485 ms`** | **`1.869 / 1.814 ms`** | **`1.145 / 1.041 ms`** | **OVER `0.400 ms` hero budget (`2.6x–4.7x`)**; `1080p low` sits at `0.401 ms`. Highest leverage: `TreePass.prepass` (`#2456` `5.2 km` impostors) + `TerrainPass.prepass` + `prepass.waterSurface` (`~0.25 ms` TBDR depth load on wet scenes). |
| **#3** | **`gpu.water`** *(refracted ocean/river surface)* | `0.595 ms` | **`0.618 ms`** | `0.571 / 0.579 ms` | `0.541 / 0.534 ms` | **PASS** (`<= 1.200 ms` hero, `0.136 ms <= 0.600 ms` laptop), now the **#3 largest single pass** on `great`, `coastal`, `bishop`, and `into_ground`. Next leverage: Phase-4 depth/shore culling & wave octave LOD on distant calm water. |
| **#4** | **`gpu.resolve`** *(TAA resolve & upscale)* | `0.543 ms` | `0.496 ms` | `0.490 / 0.528 ms` | `0.488 / 0.538 ms` | Combined `gpu.resolve + gpu.post` = **`0.875–0.992 ms`** at native `1440p` (`1.46x–1.65x` over `0.600 ms` hero budget; **`0.580 ms` PASS** at `1080p low`). Memory-bandwidth bound at `2560x1440`. |
| **#5** | **`gpu.reflections`** *(tied closely with **`gpu.post`**)* | **`0.483 ms`** (`post`: `0.419`) | `0.241 ms` (`post`: **`0.397`**) | `0.164 ms` (`post`: **`0.385`**) | **`0.530`** / `0.474 ms` (`post`: `0.411` / `0.450`) | `gpu.reflections` sits at `0.474–0.530 ms` on wide-water `great`/`bishop` (`~1.0x` of `0.500 ms` budget); `gpu.post` is `0.385–0.468 ms` across every `1440p` view. Phase-4 `PostPass` & `ReflectionsPass` work currently in flight directly targets both! |

*(#6 runner-up: `gpu.clouds` at `0.310–0.423 ms` on open-sky `1440p` views, `0.089 ms` on canyon-occluded `into_ground` — well within its `1.500 ms` hero budget.)*
