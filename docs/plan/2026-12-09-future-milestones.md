# M2 Completion Inventory & Future Milestones Plan (M3–M6)

- **Status:** proposed, for Paul to review and edit (`AGENTS.md` Rule 2)
- **Date:** 2026-12-09
- **Author:** `[antigravity gemini-4-neon]` (swarm worker `markings-ui`)
- **Order decided:** Paul chose M3 before M4 on 2026-12-09
  (`docs/decisions/2026-12-09-m3-living-ring-before-m4.md`). The rest of this plan is still
  proposed.
- **Supersedes / extends:** Section 18 of [2026-12-08-implementation-plan.md](2026-12-08-implementation-plan.md)

This document takes stock of everything shipped through M1, M1.5, M1.6, Mobile, and M2 Waves 8–14, inventories the exact remaining M2 work, and lays out concrete, parallel-safe waves for **M3 through M6** with dependency chains, hardware budgets, architectural seams, and clickable decisions for Paul in `docs/questions/2026-12-09-*.md`.

---

## 1. Where Arcward Stands Today (2026-12-09)

| Milestone | Status | What is live on `main` (or closing in Wave A/B tonight) |
| --- | --- | --- |
| **M1 "Stand on the ring"** | **Complete** | Full worker architecture (`main`, `render`, `sim`, `worldgen` pool, `audio`), `/r/<ring>` URLs, float64 coordinates + floating origin, 3 day/night schemes (`squares`, `orbital`, `artificial`), kinematic walk + log-speed fly camera, survey pointer, telemetry + D1/Cloudflare collector. |
| **M1.5 "It looks right"** | **Complete + Default-On** | All 16 Hi-Fi passes (`prepass`, `atmo-hifi`, `surfaces`, `shadows` + live `ContactShadowsRenderPass`, `water` + 14 km swells, `reflections`, `trees`, `groundcover` + rocks/shrubs, `clouds`, `ambient` GTAO, `micro-life`, `waterfalls`, `overview-skirt`, `sky-delighters`, `taa`, `post` sRGB-EOTF). Enabled **ON by default** on desktop (`docs/decisions/2026-12-08-default-m15-visual-stack.md`). |
| **M1.6 "Something to find"** | **Complete** | Notable features per sector (`worldgen-notable-features`), deterministic feature names (`address-feature-names`), `sim-atlas`, IndexedDB `app-atlas-store`, virtualised 10k-entry `ui-atlas-and-waypoints`, sector link landing. |
| **Mobile first slice** | **Complete** | `mobile-shell`, dynamic `mobile-quality-tier` governor, thumb-zone `ui-mobile-layout`, touch/drag-look input, `bench-phone-report`. |
| **M2 Waves 8–14** | **Mostly shipped** | Digging (`m2-digging-volume`, `m2-digging-mesh`, `sim-digging`, `render/digging`), Craft v1 (`contract-craft`, `sim-flycycle-and-boost`, `sim-craft-bridge`, `ui-craft`, `render-craft`), Audio (`audio-ambience`, `audio-soundscape`, `audio-captions`), Async Social & Discovery (`sim-signal-cairns`, `sky-living-artefact-signals`, `sky-arch-beacons`, `physical-artifacts`, `world-markings` `#172`, `web-postcard-og`, `sim-crash-replay`, `collector-analytics-engine`), plus closing PRs for `#166` (`ui-survey-callouts`) and `#193` (`audio-echo-stones`). |

---

## 2. Remaining M2 Inventory (What Closes M2 Cleanly)

Every remaining M2 workstream below fits cleanly behind existing flags or approved architecture decisions (`D5` decided raw WebGPU in `2026-12-09-own-renderer-for-models.md`):

| Wave | Track / Issue | Specs / Scope | Dependencies | Ready Now? |
| --- | --- | --- | --- | --- |
| **M2-14b** | **Ring Thermals & Glider Soaring PR 2/2 (`#173`)** | `docs/tasks/sim-ring-thermals.md` (UI variometer/thermal HUD, audio wind-lift cues, `?flags=ring-thermals` web wiring) | `#1027` (PR 1/2 **merged**) | **YES — unblocked now** |
| **M2-15a** | **3D Model Pipeline Foundation (`#186`, PR `#1070`)** | `contract-models`, `tools-model-glb`, `tools-model-lod`, `tools-model-import-cli` (raw WebGPU + Meshopt + KTX2) | PR `#1070` (D5 raw WebGPU **decided**) | **Unblocks on `#1070` merge** |
| **M2-15b** | **3D Model Renderer & Site Placement (`#186`)** | `render-model-reader`, `render-model-pass`, `render-model-weathering`, `render-model-workbench`, `worldgen-model-sites` | M2-15a | Follows M2-15a |
| **M2-15c** | **Craft & Ruin 3D Kits + Integration (`#186`)** | `assets-model-flycycle`, `assets-model-personal-ship`, `assets-model-ruin-kit`, `assets-models-publish`, `models-integration` | M2-15b | Follows M2-15b |
| **M2-16** | **Tiered Craft Completion (`#331`)** | Sub-Orbital Pulse / Chord Drive (Tier 4 ballistic chord hop with rotating-frame arc preview, rim-altitude thin-air cues, real GLB craft meshes from M2-15c) | `sim-flycycle-and-boost`, M2-15c | Spec ready to author |
| **M2-16** | **Collector Workerd `ringspec` Compatibility (`#878`)** | Remove `import.meta.glob` + `WebAssembly.Module` friction so `@arcward/ringspec` runs natively in `wrangler`/`workerd` (unblocks M4 `/w/` server authority & rich OG cards) | None | **YES — unassigned `found,bug`** |
| **M2-16** | **M2 Hardening & Real-GPU Budget Closure (`#736`, `#794`, `#1039`, `#1083`, `#1085`, `#1087`)** | Add `tools/check` ban on `performance.now()` in `*.test.ts` (closing `#1039`), add missing Reference Views 6–7 (`#794`), hit `< 8 ms` laptop / `< 12 ms` hero GPU across all 7 views, and bring `placePlants` (`< 2 ms`), `sweepCapsule` (`< 100 ms`), and `clusterPresenceBeacons` (`< 0.05 ms`) inside real CPU budgets. | In-flight Wave A/C PRs | Active tonight |

### Recommended M2 Exit Gate
M2 is complete when:
1. Bare `/` on desktop WebGPU renders the full M1.5 living world at **60 fps (`<= 12 ms` hero GPU)** with zero blocky coastlines, zero LOD popping, real tree + contact shadows, grounded PBR biomes, and tactile close-up groundcover.
2. `#166`, `#173`, `#193`, `#186` (at least Flycycle + Ruin Kit live in raw WebGPU), `#878`, and `#1039` are all closed on `main`.
3. `pnpm bench --visual --hardware` passes all 7 reference views (`0` console/WebGPU errors).

---

## 3. M3 — "The Living Ring" (Biospheres, Creatures, Weather & Caves)

**Design refs:** `docs/design/12-living-world.md`, `16-caves-and-underground.md`, `23-weather-atmosphere-water.md`, `25-audio.md`.
**Accepted decisions:** `2026-12-08-life-native-to-the-ring`, `2026-12-08-life-strangeness-per-ring`, `2026-12-08-ecology-simulated-everywhere`, `2026-12-08-creatures-procedural-first`, `2026-12-08-seasons-and-migrations`, `2026-12-08-weather-function-of-time`, `2026-12-08-caves`.

M3 turns a beautiful static landscape into a biosphere that looks different on every ring, moves with seasons and weather, and extends underground.

### Wave M3-A — Generated Tree of Life & Forested Arch (existing specs in `docs/tasks/`)
- **`worldgen-tree-of-life`** (`docs/tasks/worldgen-tree-of-life.md`, already specified): Generates 6–20 ring-specific botanical lineages per `RingSpec` (branching rules, leaf geometry, pigment chemistry tied to star class & strangeness), replacing the hand-written M1.5 species table.
- **`worldgen-ecology-grid`** (`docs/tasks/worldgen-ecology-grid.md`, already specified): Coarse deterministic ring-wide ecology field (biomass, seasonal bloom/dormancy wave, migration corridors, soil moisture) evaluated on demand from `(ringKey, sector, timeS)`.
- **`worldgen-overview-plants`** (`docs/tasks/worldgen-overview-plants.md`, already specified): Bakes province forest canopy & seasonal biome cover into `OverviewData` so vast forests and autumn/bloom belts read clearly across the overhead arch.

### Wave M3-B — Procedural Fauna, Flocks & Bio-Acoustics
- **`contract-fauna`** (`packages/core`, additive): `CreatureLineage`, `HerdTile`, `CreatureInstance` typed-array layouts (zero per-frame heap allocations).
- **`worldgen-fauna`**: Deterministic procedural body plans (grazer, glider/flier, shoaler, burrower, maintenance construct) derived from the ring's tree of life; places herds/flocks from `worldgen-ecology-grid` with seasonal migration paths.
- **`sim-fauna`**: Lightweight local boid/steering + terrain-conforming locomotion within `400 m` of the player (non-combat: curiosity, flee, flocking; cosmetic beyond `400 m`).
- **`render-fauna`**: GPU-instanced procedural vertex-animated meshes + skeletal-free cycle shaders (`<= 0.45 ms` hero GPU, `< 0.15 ms` laptop) casting contact/CSM shadows.
- **`audio-fauna`**: Procedural AudioWorklet bird/insect/herd calls driven by nearby ecology density & time of day, wired into `audio-captions` for accessibility.

### Wave M3-C — Deterministic Weather, Precipitation & Seasons
- **`contract-weather`** (`packages/core`): `WeatherSample` (`precipKind`, `precipRate`, `windVec`, `cloudCover`, `visibilityM`, `stormCellDistM`, `seasonPhase`).
- **`worldgen-weather`** (or `@arcward/weather`, layer 4 pure): Deterministic `weatherAt(spec, pos, timeS)` driven by ring spin, rim-wall convergence, ocean proximity, and day/night heating (`23-weather-atmosphere-water.md`).
- **`render-weather`**: GPU screen-anchored rain/snow/dust-storm sheets, wet-surface roughness darkening & puddle glints in `terrain.wgsl`/`surfaces`, volumetric cloud-cover modulation, and lightning sky flashes strictly capped inside WCAG 2.2 flash-rate limits (`tools/bench/src/flash.ts`, `30-accessibility.md`).
- **`audio-weather`**: Rain-on-ground/water/canopy and distant thunder layers on the AudioWorklet.

### Wave M3-D — Natural Caves, Undercroft & Starwells
- **`worldgen-caves`**: Deterministic 3D cave SDF & skylight starwells feeding `m2-digging-volume` (`16-caves-and-underground.md`), including buried builders' undercroft chambers just above the ring foundation datum.
- **`render-caves-lighting`**: Cave interior bounce/skylight shaft attenuation and torch/suit-lamp point-light support (`<= 0.65 ms` hero GPU; raised from 0.35 ms by decision `2026-12-13-m3-cave-lighting-budget`).

**M3 exit gate (passed 2026-12-14):** [evidence, trial links and decisions](../reviews/2026-12-11-m3-living-ring-exit-gate.md). Paul accepted the current High mix with Options switches (`2026-12-13-m3-living-ring-graduation`) and raised the cave lighting budget to 0.65 ms (`2026-12-13-m3-cave-lighting-budget`); every gate row passes on Apple Metal 3 medians; [#4853](https://github.com/PaulKinlan/ring-world/issues/4853) closed.

**M3 Budgets:** Total hero GPU stays **`<= 12.0 ms`** (`1440p 60 fps`), laptop **`<= 8.0 ms`**, sim tick **`<= 2.0 ms`**, ecology sample `< 2 µs`, fauna tile `< 1.5 ms`.

---

## 4. M4 — "Shared Worlds & Across the Ring" (`/w/`, Fast Travel & Lore)

**Design refs:** `docs/design/10-digging-and-building.md`, `13-fast-travel.md`, `22-multiplayer.md`, `24-streaming-and-lod.md`, `28-lore-and-discovery.md`.
**Accepted decisions:** `2026-12-07-digging-and-building`, `2026-12-08-one-public-world-per-ring`, `2026-12-08-shared-world-address`, `0006-cloudflare-hosting`.
**Open questions for Paul:** `docs/questions/2026-12-09-fast-travel-experience.md` (`D11`), `docs/questions/2026-12-09-multiplayer-region-scope.md` (`MP2`–`MP4`).

**M4 status (2026-12-13):** waves M4-A to M4-D and the security prerequisites are built on `main` behind flags. The remaining work to make shared worlds real and on by default is wave 46, listed with evidence in [the M4 gap audit](../reviews/2026-12-13-m4-shared-worlds-gap-audit.md).

### Wave M4-A — Under-Floor Tube Network & Rim Transit
- **`worldgen-transit`**: Deterministic transit station placement (surface entrances + buried undercroft hubs + rim-wall terminals) linked by ring-wrapping tube lines (`13-fast-travel.md`).
- **`sim-transit` + `render-transit-ride`**: Station discovery/unlock in `sim-atlas`, compressed-ride journey camera streaming low-detail terrain + flicking shadow-square day/night bands (`24-streaming-and-lod.md`), plus anti-spinward rim-wall weightless transit spectacle.

### Wave M4-B — Shared Worlds (`/w/<ring>/...`) on Cloudflare Durable Objects
- **Prerequisite:** `#878` (`@arcward/ringspec` running cleanly in `workerd`).
- **`contract-shared-world`** (`packages/core`): Region IDs (`2 km × 2 km` grid aligned to `TileKey`), versioned `WorldEditOp` union (dig, place part, cairn, marking, echo-stone, artifact), auth-free pseudonymous session token, rate-limit error codes.
- **`apps/collector` Durable Object Regions**: SQLite-backed `RegionObject` per visited `2 km²` cell using WebSocket Hibernation API (zero idle cost; zero manual secrets via `wrangler.jsonc` bindings), authoritative validation against deterministic terrain/reach rules, ordered op broadcast, and soft-abuse moderation/rollback log.
- **`apps/web` `/w/` Client Transport & Seamless `/r/` <-> `/w/` Toggle**: Connects to active region + up to 3 neighbor read-only subscriptions, optimistic local apply + server reconciliation, seamless region hand-off while walking/flying, and one-click toggle between untouched `/r/<ring>` and canonical shared `/w/<ring>`.

### Wave M4-C — Modular Building Parts & Persistent Shelters
- **`contract-building` + `content-building-kits`**: Snap-grid structural part definitions (local timber/stone + builders' alloy kits), built as GLB assets through M2's `#186` raw WebGPU model pipeline.
- **`sim-building` + `render-building`**: Placement validation (collision, support/slope check, reach), instanced weathered rendering with CSM/contact shadows, persisted locally in OPFS/IDB (`/r/`) and synced as `WorldEditOp` in `/w/`.

### Wave M4-D — Generated Ring Histories, Builders' Script & Authored Thread
- **`worldgen-lore`**: Per-ring builder culture, era, failure timeline, and consistent site inscriptions (`28-lore-and-discovery.md`).
- **`ui-script-decoder` + `render-inscriptions`**: Procedural seed-derived glyph script projected onto ruin sites & transit signs; repeated surveys decode vocabulary words inside the player's Atlas (`20-core-loop.md`), revealing directions to buried stations and fragments of the concise cross-ring authored mystery.

---

## 5. M5 — "Survival & Craft Progression" (Opt-In Pressure on Exploration)

**Design refs:** `docs/design/27-survival.md`, `10-digging-and-building.md`, `20-core-loop.md`.
**Open question for Paul:** `docs/questions/2026-12-09-survival-mode-and-tone.md` (`S1`–`S5`, `LO1`).

Survival is strictly **opt-in per save / per player** so pure Explore mode never loses its tranquil walk-and-wonder loop.

- **Wave M5-A — Needs & Ring Hazards (`sim-survival`, `ui-survival`):** Water, native-species food (from M3 `worldgen-tree-of-life` edibility traits), warmth (sudden shadow-square nights & stalled-plate freezes), thin air at high plateaus/rims/breaches, and fall damage. Tuned so exploring never turns into chore maintenance (1 meal + a few drinks per ring day).
- **Wave M5-B — Inventory, Harvesting & Salvage (`contract-inventory`, `sim-inventory`, `ui-inventory`):** Bounded pack slots/weight; dug volume materials (`m2-digging-volume`), harvested flora, and builders' salvage from ruins (`#186` ruin kits); hand crafting + shelter workstations from data-driven recipe files in `packages/content`.
- **Wave M5-C — Gear Progression & Station Repair:** Unlockable survey lenses (long-range + script decoder + thermal scanner), pressurized climbing/rim suits, repairable broken transit stations & failing artificial-light segments, and shelter respawn beacons.

---

## 6. M6 — "Beyond the Ring" (Rim Ports, System Space & Universe of Rings)

**Design refs:** `docs/design/29-leaving-the-ring.md`, `01-physics-and-scale.md`, `03-procedural-generation.md`.

- **Wave M6-A — Rim Ports & The Whole-Ring Reveal:** Landmark rim-wall launch ports above the atmosphere; assisted launch matching spin velocity (`7 km/s` on small rings, `1,225 km/s` on great rings); star-centered float64 system space showing the **entire ring, shadow plates, and star from outside** for the first time using the existing analytic ring geometry.
- **Wave M6-B — Builders' Gates, Jump Ships & Universe Map:** Inter-ring travel between distinct star systems and ring classes (gates first, player jump ships as an M5/M6 progression milestone), persistent discovered-universe star chart in the Atlas, and system-space Durable Object region hand-off.

---

## 7. Cross-Cutting Guardrails (Non-Negotiable Across M2–M6)

1. **Raw WebGPU everywhere** (`2026-12-09-own-renderer-for-models`): Zero Three.js / Babylon.js; all 3D models, creatures, and buildings render through our own passes with shared reversed-Z depth, floating origin, CSM + contact shadows, and `obs` GPU timestamp queries.
2. **Real-GPU budgets enforced continuously:** Laptop `<= 8 ms` GPU, Hero `<= 12 ms` GPU (`1440p 60 fps`), Sim `<= 2 ms`, Render CPU `<= 3 ms`, UI `<= 1 ms`, Main thread `<= 2 ms`. Every CPU timing test uses `@arcward/perfkit` `measureBudget`.
3. **Determinism & permanent links:** Pure `@arcward/detmath` + integer lattices in layers `0–4`; `/r/<ring>/...` remains untouched forever; shared edits live strictly under `/w/<ring>/...`.
4. **Zero manual Cloudflare secrets & privacy-first telemetry:** All Cloudflare bindings (D1, R2, Durable Objects, Analytics Engine) are declared in `wrangler.jsonc` and deployed via Workers Builds. Telemetry stays aggregate-only with opt-out cookie + `Sec-GPC: 1` enforcement (`32-telemetry-privacy.md`).
5. **Accessibility (`30-accessibility.md`):** WCAG 2.2 AA contrast (`>= 4.5:1`), `0.75–2.0×` UI scaling, `prefers-reduced-motion`, `forced-colors`, flash-rate bounds on weather/lightning, and synchronized directional captions for every new audio system.

---

## 8. Decisions Waiting for Paul (Clickable Options Ready)

Four focused question files accompany this plan for Paul's morning review (work continues on the recommended option only where reversible; irreversible commitments wait for Paul):

1. [2026-12-09-m3-vs-m4-priority.md](../questions/2026-12-09-m3-vs-m4-priority.md) — Milestone order after M2 (M3 Living Ring vs. M4 Shared Worlds & Fast Travel vs. parallel thin slices).
2. [2026-12-09-fast-travel-experience.md](../questions/2026-12-09-fast-travel-experience.md) — `D11`: Long-range fast travel across a ring (compressed under-floor tube + rim ride vs. instant gates vs. flight + URL only).
3. [2026-12-09-multiplayer-region-scope.md](../questions/2026-12-09-multiplayer-region-scope.md) — `MP2`/`MP3`/`MP4`: First `/w/<ring>/...` Durable Objects multiplayer slice.
4. [2026-12-09-survival-mode-and-tone.md](../questions/2026-12-09-survival-mode-and-tone.md) — `S1`–`S5` & `LO1`: Opt-in survival pressure and authored cross-ring lore thread.
