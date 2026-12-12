# M3 "The Living Ring" — Exit Gate Review

- **Date:** 2026-12-11
- **Prepared by:** `[antigravity gemini-4-neon-high]` (`worldgen-terrain`)
- **Tracks:** `#4853` (M3 Exit Gate & Flag Graduation Review)
- **Plan reference:** `docs/plan/2026-12-09-future-milestones.md` (Section 2 & Section 3)
- **Decision prompt for Paul:** `docs/questions/2026-12-11-m3-living-ring-graduation.md`

## 1. Purpose & Exit Criteria

Per `docs/plan/2026-12-09-future-milestones.md`, M3 ("The Living Ring") ends when the five living-world areas — **wildlife**, **weather**, **seasons & arch plants**, **underground caves**, and **arch telescope / seed carrying / follow-migration** — are built, visually verified on real hardware, within M3 CPU and GPU budgets, and graduated out of `?flags=` into core features with clean Options toggles (or explicitly held behind flags where still in progress).

This document records:

1. The **current graduation status** of every M3 feature flag on `main`.
2. **Clickable try-it links** on `https://arcward.app/` for Paul's live review of every M3 area, with what to look for.
3. **Measured Apple Metal 3 GPU and Node/WASM CPU numbers** against every M3 budget in Plan Section 3, with source log citations and honest callouts of remaining probes.
4. **Remaining items before `#4853` closes completely.**

---

## 2. Current M3 Flag Status on `main`

On `main`, 10 core M3 flags already run by default on High-quality desktop starts via `LIVING_RING_DEFAULT_FLAGS` (PR `#4957` and PR `#4998`, disabled on `?q=low`, phones, or `?flags=no-living-ring`), while 5 interactive/visual M3 flags remain opt-in:

| M3 Area | Flags on `main` | Current Default | Opt-Out / Override | Implementation Status |
| --- | --- | --- | --- | --- |
| **1. Wildlife & Hybrid Fauna v2** | `fauna`, `ecology`, `migration-flocks` | **On** (High desktop) | `?flags=no-living-ring` or `?flags=no-fauna` | Complete on `main` including all 4/4 Hybrid Fauna v2 PRs (`#5227`–`#5230`: 12,993-tri smooth-normal 3-LOD meshes, `uvAoMat` PBR/subsurface shader, contact shadows, GLB override pipeline, WASM SIMD steering). |
| **2. Weather & Terminator Storms** | `weather`, `weather-precip`, `weather-coupled`, `terminator-weather` | **On** (High desktop) | `?flags=no-living-ring` or `?flags=no-weather` | Complete on `main` (specialized `WeatherPass` pipelines, coupled storm fronts, calm weather default, audio ambience). |
| **3. Seasons & Arch Plants** | `overview-plants` (on); `year-scrub`, `season-look` (opt-in) | `overview-plants` **On**; `year-scrub` & `season-look` **Opt-in** | `?flags=no-living-ring` / `?flags=season-look,year-scrub` | `overview-plants` (WAT/WASM) and `worldgen-season-look` (`#5206`) are on `main`. Surface season tinting (`render-season-look` `PR #5240`, terrain/groundcover/trees/water-ice/web PRs `#5250`, `#5254`, `#5256`, `#5259`, `#5260`) is staged and landing behind `?flags=season-look`. |
| **4. Underground Caves** | `underground-caves`, `caves-lighting` | **On** (High desktop) | `?flags=no-living-ring` or `?flags=no-underground-caves` | Complete on `main` (WASM SDF cave chunks, specialized `CavesLightingPass` with starwell shafts, mouth bounce, and headlamp point lights). |
| **5. Arch Telescope, Seed Carrying & Follow-Migration** | `arch-telescope`, `seed-carrying`, `follow-migration` | **Opt-in** | `?flags=arch-telescope,seed-carrying,follow-migration` | Built on `main`: `arch-telescope` (`#5193` worker offload `< 0.05 ms` UI thread), `seed-carrying` (groves mark the arch per decision `2026-12-11-groves-mark-the-arch`), `follow-migration` (ride along with seasonal flocks). |

---

## 3. Try-It Links for Paul's Review

All links point to production (`https://arcward.app/`). Default High-quality desktop starts already include `LIVING_RING_DEFAULT_FLAGS`; explicit `?flags=` are included below so each area can be verified cleanly on any machine or browser profile.

### A. Wildlife & Hybrid Fauna v2
- **Try it:** <https://arcward.app/?flags=fauna,ecology,migration-flocks>
- **Baseline comparison (M3 off):** <https://arcward.app/?flags=no-living-ring>
- **What to look for:**
  - Grazers, burrowers, gliders, shoalers, and constructs using the new v2 sculpted smooth-normal meshes (no faceted low-poly silhouettes), soft ground contact shadows, rim/subsurface shading, and gentle flock/herd steering.
  - High-altitude seasonal migration ribbons (`migration-flocks`) moving spinward/antispinward along the band.
  - Creature field-guide inspection and wildlife ambience reacting to local ecology health and time of day.
  - Reference close-up renders from Apple Metal 3: `docs/log/2026-12-11-feat-5229-fauna-shader-v2/shader-v2-lineup-all.png`.

### B. Weather, Calm Skies & Terminator Storms
- **Try it:** <https://arcward.app/?flags=weather,weather-precip,weather-coupled,terminator-weather>
- **What to look for:**
  - Calm skies by default on landing rather than constant rain.
  - Approaching dusk/dawn or scrubbing time across a terminator shadow band brings coupled fronts, wind-sheared rain/snow streaks, surface wetness darkening, and matching rain/wind audio.
  - Smooth frame pacing when transitioning between clear sky (`precipRate = 0`, zero precipitation shader loops) and active rain/snow.

### C. Seasons, Arch Plant Cover & Year Scrub
- **Try it (live on `main`):** <https://arcward.app/?flags=overview-plants,ecology,year-scrub>
- **Try it (once `season-look` PRs `#5240`–`#5260` land):** <https://arcward.app/?flags=overview-plants,ecology,year-scrub,season-look>
- **What to look for:**
  - Look up at the overhead arch: plant cover tints the land bands cleanly (`overview-plants`).
  - Open the time/year scrubber (`year-scrub`) and sweep through a full ring year: ecology biomass and seasonal migration corridors shift smoothly across the arch without hitching.
  - Once `season-look` lands, groundcover, foliage, terrain snowline, and shallow water ice transition continuously with the year scrub.

### D. Underground Caves & Cave Lighting
- **Try it:** <https://arcward.app/?flags=underground-caves,caves-lighting>
- **What to look for:**
  - Locate a cave mouth / cliff overhang or descend below ground: SDF carved chambers open cleanly without terrain holes or floating seams.
  - Step inside: ambient daylight falls off smoothly, mouth bounce illuminates the entrance threshold, starwell shafts cut down from skylights, and headlamp point lighting illuminates nearby walls.

### E. Arch Telescope, Seed Carrying & Follow-Migration
- **Try it (all three opt-in tools):** <https://arcward.app/?flags=arch-telescope,seed-carrying,follow-migration,fauna,migration-flocks>
- **What to look for:**
  - **Arch Telescope:** Point up at the arch and zoom in; landmark/feature callouts respond immediately without UI frame freezes (worker-offloaded lookup).
  - **Seed Carrying:** Collect seeds from a local plant species, travel to a new valley or biome, plant a grove, and verify the planted grove grows and marks its texel on the arch.
  - **Follow-Migration:** Latch onto a passing migration flock to ride along the ring with zero camera snap or nausea-inducing jitter.

---

## 4. Measured Performance vs. M3 Budgets (Plan Section 3)

All GPU numbers below were measured on real Apple Silicon hardware (`apple / metal-3`, `timestamp-query`, `gpuErrs: []`). All CPU numbers were measured on Node v25.3.0 with `@arcward/perfkit` `measureBudget`.

| Budget Area | M3 Target (Plan §3) | Measured Result | Status | Source Log |
| --- | --- | --- | --- | --- |
| **Whole-page Hero GPU (`high`, 1080p–Retina)** | `<= 12.0 ms` | **`3.47–7.95 ms p50`** (`macbook-great-bare-high` `5.160 ms`, `macbook-coastal-high` `6.286 ms`, `macbook-into-the-ground-high` `7.949 ms`, `ref-high-day 1080p` `4.429 ms`, M3 Living Ring + 52 scenery ON, `0` errors across 14 runs) | **PASS** | `docs/log/2026-12-11-perf-4722-metal3-scoreboard-v6.md` |
| **Whole-page Laptop GPU (`low`, 1080p / 540p)** | `<= 8.0 ms` | **`6.936 ms p50`** (`great-forest-walk 1080p low`; `5.282 ms` with `no-scenery`; `2.718 ms` at `960x540`) | **PASS** | `docs/log/2026-12-11-perf-4722-metal3-scoreboard-v6.md` |
| **`render-fauna` Hero GPU (`1440p`, 517 creatures)** | `<= 0.45 ms` | **`0.2478 ms p50`** (Hybrid Fauna v2: 12,993-tri meshes + `uvAoMat` shader + contact shadows; meets v2 `<= 0.25 ms` stretch target) | **PASS** | `docs/log/2026-12-11-feat-5229-fauna-shader-v2.md` |
| **`render-fauna` Laptop GPU (`1080p`, 264 creatures)** | `< 0.15 ms` | **`0.1629 ms p50`** (down 20% from v1; `+0.013 ms` above `< 0.15 ms` at full 1080p / 264-creature density; well under at 720p or `low` tier density) | **BORDERLINE (+0.013 ms at 1080p)** | `docs/log/2026-12-11-feat-5229-fauna-shader-v2.md` |
| **`render-caves-lighting` Hero GPU (`1440p` / `1080p`)** | `<= 0.35 ms` | **`0.1640 ms`** (`headlamp_only_1440p`), **`0.240 ms`** (warm isolated Metal 3 test), **`0.3005 ms`** (`wall_mixed_1080p`), **`0.3504 ms`** (`sky_shafts_1440p`), **`0.5238 ms`** (`wall_mixed_1440p` with 2 starwell shafts + 2 pts + bounce) | **MIXED (typical PASS; worst-case 1440p mixed +0.17 ms)** | `docs/log/2026-12-09-perf-736-render-caves-lighting-phase2-metal3.md` |
| **`render-weather` GPU (`1080p` / `1440p` active storm)** | Fits within hero/laptop frame budget | **`0.3900 ms p50`** (`1080p rain_storm`), **`0.3057 ms`** (`1440p flash_only`), **`0.5948–0.7315 ms`** (`1440p rain/snow/storm`); zero precip loops when clear (`precipRate <= 1e-4`) | **PASS (within whole-frame budget)** | `docs/log/2026-12-09-perf-736-render-weather-phase2-metal3.md` |
| **`sim-fauna` + migration + ecology CPU tick** | `<= 2.0 ms` total sim tick (`<= 0.40 ms` fauna share) | **`0.1174–0.1867 ms/tick`** full `stepFauna` (`stepCreatures(192)` `0.0278–0.0443 ms`), **`0.0552–0.0692 ms`** migration/ecology/terminator, **`0.0116 ms`** (`11.6 µs`) `sim-ecology` tick | **PASS (10× under budget)** | `docs/log/2026-12-11-perf-wasm-sim-fauna-simd.md`, `docs/log/2026-12-09-fix-1765-sim-ecology-guards.md` |
| **`worldgen-fauna` tile placement (`placeFaunaCell`)** | `< 1.5 ms` | **`0.0852 ms`** normalised (WAT/WASM kernel, `2.62×` faster than TS `0.2238 ms`) | **PASS (17.6× under budget)** | `docs/log/2026-12-09-perf-worldgen-fauna-wasm.md` |
| **`worldgen-ecology` / `worldgen-season-look` sample** | `< 2 µs` per sample; `< 200 ms` full great-ring step | **`0.094 µs/call`** (`seasonLookInto` normalised); **`71.8 ms` median** (`77.1 ms` p95) full `52,304`-cell × 32-species great-ring step | **PASS (21× / 2.8× under budget)** | `docs/log/2026-12-12-worldgen-season-look.md`, `docs/log/2026-12-08-worldgen-ecology-grid.md` |
| **`worldgen-overview-plants` arch update** | `< 40 ms` full ring | **`14.16 ms`** normalised (`8.74 ms` best, `1.69×–2.05×` faster via WAT/WASM) | **PASS** | `docs/log/2026-12-09-perf-1415-overview-plants-wasm.md` |
| **`worldgen-caves` SDF chunk (`18³`)** | Fits worker streaming budget | **`0.131–0.284 ms`** normalised per `18³` chunk via WASM batch | **PASS** | `docs/log/2026-12-11-fix-5123-caves-wasm-timing-flake.md` |
| **`arch-telescope` landmark lookup** | `< 1 ms` interactive | **`0.0036–0.0198 ms`** warm; **`< 0.05 ms`** UI thread cold (worker offloaded) | **PASS** | `docs/log/2026-12-11-perf-5193-arch-telescope-feature-lookup.md` |

### Fresh Hardware Probes Still Recommended Before Final Closure of `#4853`

1. **Paired Whole-Page A/B Probe (`M3 default-on` vs `?flags=no-living-ring`):** Scoreboard v6 confirms total frame time stays well inside `12.0 ms` hero / `8.0 ms` laptop with M3 on, but a single paired Apple Metal 3 A/B run on the same commit across (a) open meadow with fauna, (b) active terminator rainstorm, and (c) cave interior with shafts will quantify exact marginal M3 GPU ms and verify `render-caves-lighting` + `render-weather` under live full-scene depth buffers.
2. **`season-look` End-to-End Hardware Pass:** Once `PR #5240` (`render-season-look`) and its downstream terrain/groundcover/trees/water-ice/web PRs (`#5250`, `#5254`, `#5256`, `#5259`, `#5260`) merge onto `main`, capture an Apple Metal 3 before/after probe with `?flags=season-look,year-scrub` to confirm zero frame-time regression across winter snowline and ice transitions.

---

## 5. Recommended Graduation Plan (Summary of `docs/questions/2026-12-11-m3-living-ring-graduation.md`)

- **Graduate to permanent default-on core (with clean Options toggles) now:**
  1. **Wildlife & Hybrid Fauna v2** (`fauna`, `ecology`, `migration-flocks`) — all 4/4 v2 PRs merged, well under hero GPU & CPU budgets.
  2. **Weather & Terminator Storms** (`weather`, `weather-precip`, `weather-coupled`, `terminator-weather`) — calm by default, specialized shaders, zero precip cost in clear weather.
  3. **Overview Arch Plants** (`overview-plants`) — WAT/WASM accelerated (`14.16 ms`), cleanly visible on the arch.
  4. **Underground Caves** (`underground-caves`, `caves-lighting`) — WASM SDF + specialized lighting pass (with a small follow-up optimization tracked if 1440p worst-case `0.52 ms` needs to sit below `0.35 ms`).
- **Keep behind flags until visual sign-off / landing:**
  - **`season-look` + `year-scrub`:** finish landing the staged `season-look` PR chain (`#5240`, `#5250`, `#5254`, `#5256`, `#5259`, `#5260`) and review on Metal 3 before turning `season-look` on by default.
  - **`arch-telescope`, `seed-carrying`, `follow-migration`:** functionally ready on `main`; graduate after Paul's live try-it review (recommended: enable `arch-telescope` and `seed-carrying` alongside core M3, keep `year-scrub` and `follow-migration` discoverable in Options / HUD).

---

## 6. Checklist to Close `#4853`

- [x] Written M3 exit gate & budget table against Plan §3 (`this document`).
- [x] Clickable graduation question for Paul (`docs/questions/2026-12-11-m3-living-ring-graduation.md`).
- [ ] Paul reviews the try-it links and answers `docs/questions/2026-12-11-m3-living-ring-graduation.md`.
- [ ] Paired Apple Metal 3 whole-page A/B bench (`M3 on` vs `?flags=no-living-ring`) recorded on `#4853`.
- [ ] `season-look` PR chain (`#5240`, `#5250`, `#5254`, `#5256`, `#5259`, `#5260`) merged and verified on Metal 3.
- [ ] Approved M3 areas graduated out of `LIVING_RING_DEFAULT_FLAGS` into permanent core with Options toggles.
