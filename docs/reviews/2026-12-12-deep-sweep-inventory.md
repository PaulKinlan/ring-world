# Deep Sweep Phase 1 Inventory — Flag Audit, Overlapping Stacks, Code Bloat & Cold-Boot Bundle Breakdown

- **Date:** 2026-12-12
- **Baseline:** `origin/main` @ `94ee790d5`
- **Tracks:** `#5374` (Deep Sweep), `#4765` (Cold-boot JS diet), `#5375` (Quiet Wonder & Discovery), `#5376` (Perf Dashboard & Auto-Research), `#5378` (HTML-in-Canvas UI)
- **Accepted Decisions:**
  - [`docs/decisions/2026-12-12-deep-sweep-serene-core-and-pruning.md`](../decisions/2026-12-12-deep-sweep-serene-core-and-pruning.md) (*Serene bare `/` (~35–45 core flags)*)
  - [`docs/decisions/2026-12-12-quiet-wonder-discovery-loop.md`](../decisions/2026-12-12-quiet-wonder-discovery-loop.md) (*Quiet wonder & discovery*)
  - [`docs/decisions/2026-12-12-html-in-canvas-glass-hud-and-world-screens.md`](../decisions/2026-12-12-html-in-canvas-glass-hud-and-world-screens.md) (*Graduate 3D `world-screens` + shader-composited HTML-in-Canvas glass HUD*)

---

## 1. Executive Summary & Measured Ground Truth (`94ee790d5`)

- **Feature flags (`README.md` / `flags-doc`):** **279 total** — **134 ON by default** (`47` `page`, `66` `render`, `21` `page + render`), **145 OFF** (`69` `page`, `34` `page + render`, `41` `render`, `1` `sim`).
- **Flag registry overhead:** `171` flag files under `apps/web/src/flags/*.ts` (`11,767` non-test lines); `132` carry static value imports, pulled eagerly into initial HTML preload chunk `configure-XUWJN5r5.js` (`163.2 kB` raw / `42.3 kB` gz).
- **Render pass proliferation:** `166` `packages/render/src/*/pass.ts` modules (`94` default-active `pass-*.js` chunks totaling **`3,385.1 kB` raw / `1,138.8 kB` gz** on bare `/`; `51` are `SCENERY_DEFAULT_FLAGS` alone at **`1,069.7 kB` raw / `406.1 kB` gz**).
- **Target Serene Core (Phase 2 execution):** **41 default-on flags** (`-93` default-on flags, `-69.4%`) — landing squarely inside Paul's **~35–45** target, expanding modestly to **~44–46** as `#5375` (`Quiet Wonder`) and `#5378` (`HTML-in-Canvas`) stage their curated graduations.

| Disposition Bucket | Total Flags | Currently ON | Currently OFF | Net Bare `/` Change |
| --- | ---: | ---: | ---: | --- |
| **1. Keep Default-On** | 41 | 41 | 0 | Stays ON (serene bare `/` core) |
| **2. Consolidate** | 23 | 16 | 7 | Merge into canonical subsystem / baseline |
| **3. Demote to Opt-In** | 76 | 76 | 0 | Switch OFF by default; keep reachable via `?flags=` |
| **4. Candidate Delete** | 33 | 0 | 33 | Remove duplicate, wrapper, or Earth-creature passes |
| **5. Graduate Next (`#5375`/`#5378`)** | 11 | 1 | 10 | Polish & stage ON under accepted `#5375`/`#5378` plans |
| **6. Keep Opt-In** | 95 | 0 | 95 | Remains opt-in (M4–M6, dev, hardware, creator tools) |
| **Total** | **279** | **134** | **145** | **Target bare `/`: 41 flags** |

---

## 2. Production Bundle Chunk Breakdown (`@arcward/web`, `vite build`)

Measured on `origin/main` (`94ee790d5`) via `pnpm --filter @arcward/web build` (`dist/index.html` + `1,265` non-sourcemap assets = `156,291.1 kB` raw / `107,932.5 kB` gz total across all code, GLBs, and 2K/1K KTX2/PNG surfaces):

### 2.1 Asset Totals Across `apps/web/dist/`

| Asset Category | Files | Raw Size | Gzip Size | Notes |
| --- | ---: | ---: | ---: | --- |
| Surface textures (`assets/surfaces/`) | 105 | 85,492.2 kB | 85,084.3 kB | 2K BC KTX2, 2K PNG fallbacks, 1K BC KTX2 (streamed on demand) |
| `*.glb` models | 150 | 50,398.8 kB | 14,707.0 kB | Fauna, trees, ruins, craft (lazy-loaded on demand) |
| `*.js` chunks total | 990 | 19,410.0 kB | 7,310.8 kB | Main app, workers, 166 passes, 141 feature `boot-*`, 34 worklets |
| `*.jpg`, `*.json`, `*.png`, HTML, SVG, manifest | 20 | 989.9 kB | 830.4 kB | Manifest, OG images, tiny HTML shells |

### 2.2 Cold-Boot Bare `/` Critical Path (HTML Entry + Immediate Boot + Workers)

1. **HTML Initial `<script>` + `<link rel="modulepreload">` (13 chunks): `448.4 kB` raw / `149.2 kB` gz**
   - `assets/layout-CM6QaIGf.js` — **`157.7 kB` raw / `59.1 kB` gz** (`74` files: pulls `packages/detmath` + `wasm/bytes`, `packages/light` + `wasm/bytes`, `packages/content`, `packages/address/daily/*`, `packages/core`, `packages/input`, `packages/obs` via eager flag helpers & `app.ts`).
   - `assets/configure-XUWJN5r5.js` — **`163.2 kB` raw / `42.3 kB` gz** (`172` files: eager `import.meta.glob('../flags/*.ts')` + `132` static value imports for ALL flags, including `145` OFF flags).
   - `assets/app-DJtpcJxW.js` — `55.4 kB` raw / `19.7 kB` gz; `assets/wire-D1vcoirI.js` — `34.8 kB` raw / `12.2 kB` gz; `assets/flags-hdqcE4lK.js` — `9.1 kB` raw / `3.6 kB` gz; remaining 8 tiny entry/helper chunks = `28.2 kB` raw / `12.3 kB` gz.
2. **Immediate Main-Thread Default-On `boot` Imports:**
   - `assets/onboarding-boot-D36kKPBH.js` — **`389.9 kB` raw / `100.8 kB` gz** (`53` files: eagerly pulls ALL **25 `EAGER_PANELS`** from `packages/ui/src/lazy.ts`, plus `@arcward/light`, `@arcward/ringspec`, `perf-profiler`).
   - Default-on `audio-director` (`boot-D232TG2W.js`: `116.9 kB` / `33.7 kB` gz) + overlapping `audio-soundscape` / `audio-ambience` / `audio-stings` + `worklet-*` (`265.6 kB` gz total across worklet chunks).
   - Heavy dormant/secondary default-on `boot-*` modules: `flight-autopilot` (`24.9 kB` gz), `live-presence` (`19.4 kB` gz), `field-guide` (`17.6 kB` gz), `expedition-journal` (`16.4 kB` gz), `system-space` (`15.4 kB` gz), `shared-edits` (`15.1 kB` gz), `ring-atlas` (`14.1 kB` gz), `flag-hub` (`13.6 kB` gz), `echo-stones` (`13.0 kB` gz), `sound-mixer` (`12.8 kB` gz), `ring-minimap` (`12.3 kB` gz), `hydro-skimmer` (`10.7 kB` gz).
3. **Worker Startup Static Closures & Active Passes:**
   - **Render Worker:** entry `render-DWr28Ol7.js` (`33.9 kB` / `15.1 kB` gz) -> `render-boot-bzXwOlAF.js` (**18 static chunks = `544.7 kB` raw / `201.6 kB` gz**) **plus 94 active `pass-*.js` chunks (`3,385.1 kB` raw / `1,138.8 kB` gz = `91` default-flag passes + `3` bare-root lazy worker passes `digging`/`building`/`world-markings`)**:
     - M1.5 core (`20` files): `1,142.9 kB` raw / `346.4 kB` gz
     - Terrain core + M1 fallback sky/atmosphere + `craft` (`4` files): `492.5 kB` raw / `147.8 kB` gz
     - **`SCENERY_DEFAULT_FLAGS` (`51` files): `1,069.7 kB` raw / `406.1 kB` gz** (`50` demoted scenery passes = `1,050.9 kB` raw / `398.9 kB` gz; `arch-optics` kept = `18.8 kB` / `7.2 kB` gz)
     - `LIVING_RING_DEFAULT_FLAGS` (`7` pass files): `231.7 kB` raw / `81.7 kB` gz
     - `WORLD_OBJECTS_DEFAULT_FLAGS` (`5` pass files): `191.4 kB` raw / `64.0 kB` gz
     - `DOCKED_TOOLS_DEFAULT_FLAGS` (`4` pass files): `108.3 kB` raw / `38.7 kB` gz
     - Bare-root lazy worker passes (`digging`, `building`, `world-markings` — `3` files): `148.5 kB` raw / `54.1 kB` gz
   - **Sim Worker:** `sim-boot-DzkWLfXj.js` (**21 static chunks = `771.1 kB` raw / `298.6 kB` gz**).
   - **Worldgen Worker:** `worldgen-boot-By9cNOwW.js` (**`540.2 kB` raw / `206.6 kB` gz**).
   - **Helper Workers & Duplicated Chunk Splits:** `patch-worker-boot` (`380.8 kB` / `148.3 kB` gz), `world-probe-worldgen-boot` (`387.9 kB` / `143.5 kB` gz), `site-worker-boot` (`299.5 kB` / `116.6 kB` gz), `start-view-worker` (`262.7 kB` / `100.5 kB` gz), and 3 separate `layers-*.js` chunks (`164.0 kB`, `163.9 kB`, `142.5 kB` raw = `184.3 kB` gz total across worker graphs).

---

## 3. Top 10 Cold-Boot & Dead-Weight Removal Wins (`Refs #5374, #4765`)

| Rank | Optimization / Removal | Affected Area | Measured / Estimated Savings |
| ---: | --- | --- | --- |
| **1** | **Demote `50` noisy `SCENERY_DEFAULT_FLAGS` + `4` premature docked tool passes off bare `/`** | `apps/web/src/skeleton/{wire,scenery-defaults}.ts` | **`-54` fewer Render Worker HTTP chunks; `-437.6 kB` gz (`-1,159.2 kB` raw) & shader pipelines off bare `/` boot** |
| **2** | **Split dormant `EAGER_PANELS` out of `onboarding-boot`** (`25` panels -> `~7` initial bare-`/` panels) | `packages/ui/src/{lazy,mount}.ts`, `apps/web/src/ui/onboarding-boot.ts` | **`-50 to -65 kB` gz off `onboarding-boot` (`100.8 kB` gz -> `~40 kB` gz)** + deferred `@arcward/light`/`ringspec`/`perf-profiler` |
| **3** | **Replace eager `import.meta.glob('../flags/*.ts')` with static metadata manifest** (like `render-pass-flags.ts`) | `apps/web/src/skeleton/flags.ts`, `apps/web/src/flags/*.ts` | **`-38 to -42 kB` gz off initial HTML `modulepreload` (`configure-XUWJN5r5.js`)** + eliminates parsing 171 flag wrappers at tick 0 |
| **4** | **Decouple `detmath`, `light`, `content`, and `address/daily` off `layout-CM6QaIGf.js`** | `apps/web/src/app.ts`, `skeleton/wire.ts`, `flags/four-tier-quality.ts`, `flags/cylinder-light-sources.ts` | **`-35 to -48 kB` gz off initial HTML `modulepreload` (`layout-CM6QaIGf.js` `59.1 kB` gz)** |
| **5** | **Demote dormant/secondary bare-`/` page tools & consolidate audio/weather/caves** | `flight-autopilot`, `live-presence`, `field-guide`, `expedition-journal`, `shared-edits`, `ring-atlas`, `ring-minimap`, `sound-mixer`, `hydro-skimmer`, `audio-*` | **`-150+ kB` gz off post-boot main-thread JS fetches & DOM/worker mount work** |
| **6** | **Prune `33` dead/duplicate/Earth-creature render passes & `6` 9–10L wrapper folders** | `packages/render/src/*/pass.ts` | **`-40,000+` LOC TS/WGSL removed; `-400+ kB` gz off total build; faster Vite build, lint & Vitest** |
| **7** | **Consolidate `3` concurrent audio stacks & decompose `audio-director` (`#5308`)** | `apps/web/src/audio-director/{boot.ts (4,993L), types.ts (4,072L), test (6,985L)}`, `audio-{ambience,soundscape,stings}` | **Removes duplicated audio graphs & `AudioWorklet` warmups (`265.6 kB` gz total worklet chunks)** |
| **8** | **Deduplicate `render-bridge` / `~105L` `page + render` flag factory boilerplate** | `apps/web/src/flags/*.ts`, `apps/web/src/*/render-bridge.ts` | **Eliminates `30+` duplicated 105-line flag templates (`~3,000` LOC) + redundant bridge chunk wrappers** |
| **9** | **Deduplicate shared `layers-*.js` worker vendor chunks & shrink `render-shim`/`sim-shim`** | `apps/web/vite.config.ts`, worker imports | **Avoids shipping 3 near-identical `layers-*.js` (`~64 kB` gz each) & heavy `layout-*.js` pulls in shims** |
| **10** | **Keep lazy bare-root worker flags zero-overhead & avoid eager `models` GLB pre-decode unless sighted** | `apps/web/src/skeleton/bare-launchers.ts`, `packages/render/src/models/` | **Zero idle draw/pipeline stall while preserving instant click-to-launch Dig/Draw/Build/Craft** |

---

## 4. Overlapping Stacks & Largest Modules to Simplify / Split

### 4.1 Duplicate & Overlapping Subsystems
- **Audio (`5` flags, `9,271` LOC in `audio-director` + `4,639` LOC in `audio/` + `73,812` LOC in `packages/audio`):** Bare `/` starts `audio-director` (`boot.ts` `4,993L`, `types.ts` `4,072L`, `audio-director.test.ts` `6,985L` — `#5308`), `audio-soundscape`, `audio-ambience`, and `audio-stings` simultaneously, while `ambient-mixer` (OFF) duplicates `sound-mixer` (ON).
- **Weather (`4` default-on flags + `3` off duplicates):** `weather`, `weather-precip`, `weather-coupled`, `terminator-weather` all run on bare `/`; meanwhile `cloud-lightning`, `snow-squalls`, `cloud-virga` sit off.
- **Sky / Halos / Glows / Micro-Life (`25+` overlapping passes):** `ice-halo` vs `halo-sundogs`; `noctilucent` vs `noctilucent-clouds`; `galactic-rift` vs `galactic-band`; `shore-glow` vs `sea-phosphor`; `valley-inversion` vs `valley-mist`; `zodiacal-band` vs `twilight-arch`+`gegenschein`; `subsun-glint`+`subsun-glitter`+`circumzenithal-arc` vs `sun-pillars`; `cloud-glories` vs `cloud-glory`; `meadow-fireflies`+`canopy-spores` vs `micro-life`; `eclipse-corona`+`solar-corona`+`rim-meteors` vs `sky-delighters`; `sun-shafts` vs `atmo-hifi`.
- **Earth Creatures Contradicting Lore (`14` render passes, `~20,000+` LOC):** `canyon-swifts`, `kelp-forest`, `lagoon-manta`, `lagoon-turtles`, `meadow-butterflies`, `meadow-fireflies`, `ocean-albatross`, `ocean-dolphins`, `ocean-spouts`, `reef-jellyfish`, `reef-shoals`, `river-dragonflies`, `sky-flocks`, `thermal-eagles` conflict with `2026-12-08-life-native-to-the-ring` (`fauna`).
- **Tiny Pass Alias Directories (`6` folders of 9–10 lines):** `shader-debug-depth`, `shader-debug-distance`, `shader-debug-normals` (redundant with `shader-debug`), plus `atmo-hifi-apply`, `hifi-sky`, `contact-shadows` URL-flag entry shims.
- **Duplicated `page + render` Flag Wrapper Boilerplate:** `30+` files in `apps/web/src/flags/` are ~105–113 lines each with identical `app.workers` port forwarding & `@arcward/obs` recording; replaceable by a compact parameterized descriptor helper.
- **Large God Files (non-test LOC):** `apps/web/src/audio-director/boot.ts` (`4,993L`, `#5308`), `apps/web/src/audio-director/types.ts` (`4,072L`, `#5308`), `packages/render/src/terrain/pass.ts` (`3,883L`), `packages/render/src/clouds/pass.ts` (`3,448L`), `packages/render/src/fauna/meshes.ts` (`3,327L`), `packages/render/src/reflections/ssr.ts` (`2,807L`), `packages/render/src/trees/pass.ts` (`2,782L`), `packages/worldgen/src/life/placement/density.ts` (`2,682L`), `apps/web/src/fast-travel/model.ts` (`2,535L`), `packages/render/src/water/pass.ts` (`2,409L`), `packages/render/src/groundcover/pass.ts` (`2,284L`), `packages/render/src/models/pass.ts` (`2,169L`), `apps/web/src/fast-travel/boot.ts` (`2,050L`), `apps/web/src/expedition-journal/boot.ts` (`2,002L`), `apps/web/src/flight-autopilot/boot.ts` (`1,955L`), `apps/web/src/options-drawer/boot.ts` (`1,951L`), `apps/web/src/ring-atlas/boot.ts` (`1,876L`), `apps/web/src/building/boot.ts` (`1,857L`), `packages/render/src/frame/renderer.ts` (`1,818L`), `packages/render/src/terrain/cache.ts` (`1,814L`). Plus `apps/web/src/flags/ui-onboarding-and-privacy.ts` (`#5309`) and `apps/web/src/ui/onboarding-boot.ts` (`434L`, `25` `EAGER_PANELS`).

---

## 5. Complete 279-Flag Disposition Ledger

Every flag in `README.md` (`279` total) is listed below across its exact disposition bucket.

### 5.1 Keep Default-On — Serene Bare `/` Core (41 flags)

| Flag | Current Default | Read by | Action / Rationale |
| --- | --- | --- | --- |
| `app-atlas-store` | **on** | page | Local IndexedDB ring-atlas persistence |
| `arch-optics` | **on** | render | Signature overhead Ringworld Arch atmospheric realism |
| `atmo-hifi` | **on** | page + render | Hillaire multi-scattering atmosphere & sky |
| `audio-director` | **on** | page | Canonical unified Web Audio & WCAG captions stack (after #5308 split) |
| `class-atmosphere` | **on** | page | D1 per-ring-class star spectrum & air (0 per-frame cost) |
| `contextual-hud` | **on** | page | Keeps bare `/` calm by hiding inactive telemetry panels |
| `controls-guide` | **on** | page | Essential `?` key/touch/gamepad quick-reference |
| `craft` | **on** | page + render | Lazy-launched Suit / Flycycle / Ship exploration (0 bare boot JS) |
| `ecology` | **on** | page + render | Ring seasonal biome/ecology coupling |
| `fauna` | **on** | page + render | Ring-native procedural wildlife (< 400 m) |
| `first-light` | **on** | page | Reactive dawn/eclipse arrival framing |
| `flag-hub` | **on** | page | Live flag switcher while alpha testing (#4856 hides pre-launch) |
| `four-tier-quality` | **on** | page | Ultra/High/Medium/Low GPU tiering & auto-downshift |
| `input-touch-and-drag-look` | **on** | page | Mouse drag, touch thumb-zones & keyboard look bindings |
| `instant-class-switch` | **on** | page | 1-9 / Keep-view class switching |
| `lighter-graphics-offer` | **on** | page | Remembered low-FPS lighter graphics card |
| `micro-life` | **on** | page + render | Subtle sunlit pollen & twilight fireflies |
| `mobile-quality-tier` | **on** | page | Phone Low start + dynamic resolution scale (no desktop cost) |
| `mobile-shell` | **on** | page | Coarse-pointer fullscreen/landscape/wake-lock shell (no desktop cost) |
| `models` | **on** | page + render | 3D monoliths, ruins, stations & lazy craft meshes |
| `overview-skirt` | **on** | render | Overview-driven curved horizon skirt |
| `photo-mode` | **on** | page | Clean Shift+P capture & framing guides |
| `render-ambient` | **on** | render | Ambient occlusion pass |
| `render-clouds` | **on** | render | Volumetric cloud pass |
| `render-ground-cover` | **on** | render | Procedural grass & groundcover |
| `render-hifi` | **on** | page + render | M1.5 16-pass visual stack umbrella |
| `render-post` | **on** | render | Tonemapping & post-processing |
| `render-reflections` | **on** | render | SSR + octahedral sky/arch reflections |
| `render-shadows` | **on** | render | Cascaded shadow maps & contact shadows |
| `render-terrain` | **on** | render | Core WebGPU clipmap terrain pass |
| `render-trees` | **on** | render | Procedural ring-native tree pass |
| `render-water` | **on** | render | High-fidelity ocean & river water pass |
| `render-waterfalls` | **on** | render | Waterfalls & rim cascades |
| `sky-delighters` | **on** | page + render | Sister rings, shooting stars & eclipse corona |
| `surfaces` | **on** | render | PBR procedural surface material library |
| `taa` | **on** | render | Temporal anti-aliasing resolve |
| `traversal-feel` | **on** | page | Brisk walk, sprint, coyote jump & damped Free-Fly feel |
| `ui-mobile-layout` | **on** | page | Phone Menu + thumb-zone layout (no desktop cost) |
| `ui-onboarding-and-privacy` | **on** | page | Core overlay, survey reticle & privacy notice (slim EAGER_PANELS) |
| `underground-caves` | **on** | page + render | Subterranean cavern glow & CaveReverb (absorbs caves-lighting) |
| `weather` | **on** | page | Synoptic weather & gentle rainfall (consolidates precip/coupled) |

### 5.2 Consolidate & Graduate Plumbing (23 flags)

| Flag | Current Default | Read by | Action / Rationale |
| --- | --- | --- | --- |
| `a11y-settings` | **on** | page | Merge scale/contrast/reduced-motion/captions into Options drawer |
| `ambient-mixer` | off | page | Duplicate of `sound-mixer`; fold 5-stem controls into single mixer |
| `app-sector-link-landing` | **on** | page | Graduate sector arrival framing into baseline boot / `#5375` |
| `audio-ambience` | **on** | page | Merge procedural wind/shore ambience into `audio-director` |
| `audio-soundscape` | **on** | page | Merge terrain/biome acoustic emitters into `audio-director` |
| `audio-stings` | **on** | page | Merge earned-moment stings into `audio-director` |
| `caves-lighting` | **on** | page + render | Fold cave skylight/headlamp lighting into `underground-caves` |
| `cloud-glories` | off | page + render | Duplicate M3 pass of `cloud-glory`; unify one cloud-glory pass |
| `compat-request` | **on** | page | Graduate post-WebGPU-failure compatibility probe into error panel |
| `crash-replay` | **on** | page | Graduate 30s quantized input replay directly into `@arcward/obs` telemetry |
| `gamepad-haptics` | **on** | page | Fold gamepad dual-rumble feedback into `@arcward/input` & Options |
| `keyboard-lock` | **on** | page | Graduate Esc-to-Options fullscreen lock into core input layer |
| `living-explore` | off | page | Superseded showcase bundle once `#5374` + `#5375` core ships |
| `options-drawer` | off | page | Graduate unified drawer directly into core Options (`KeyO`/menu) |
| `photo-studio` | off | page | Fold composition guides & solo lighting presets into `photo-mode` |
| `postcard` | off | page | Fold 1-click clean postcard capture directly into `photo-mode` |
| `render-atmosphere` | **on** | render | Internal M1 fallback when `no-atmo-hifi` (remove standalone flag noise) |
| `render-sky` | **on** | render | Internal M1 fallback when `no-atmo-hifi` (remove standalone flag noise) |
| `ui-adaptive-scrim` | **on** | page | Graduate into baseline `@arcward/ui` HUD scrim behavior |
| `ui-atlas-and-waypoints` | off | page | Unify survey readout & waypoint discovery under `#5375` / `waypoints` |
| `weather-coupled` | **on** | page | Merge wind-slanted storm coupling directly under `weather` |
| `weather-precip` | **on** | page + render | Merge rain/snow/wet-sheen pass directly under `weather` |
| `web-pressure-signal` | **on** | page | Graduate ComputePressure sampling directly into `@arcward/obs` |

### 5.3 Demote to Opt-In (76 flags: 50 Scenery + 26 M4–M6 / Secondary HUD)

| Flag | Current Default | Read by | Action / Rationale |
| --- | --- | --- | --- |
| `airglow-limb` | **on** | render | Noisy/High-only scenery pass; move to `?flags=<name>` / `scenery` / Ultra |
| `alpine-spindrift` | **on** | render | Noisy/High-only scenery pass; move to `?flags=<name>` / `scenery` / Ultra |
| `anticrepuscular-rays` | **on** | render | Noisy/High-only scenery pass; move to `?flags=<name>` / `scenery` / Ultra |
| `arch-earthshine` | **on** | render | Noisy/High-only scenery pass; move to `?flags=<name>` / `scenery` / Ultra |
| `axial-beams` | **on** | render | Noisy/High-only scenery pass; move to `?flags=<name>` / `scenery` / Ultra |
| `banner-clouds` | **on** | render | Noisy/High-only scenery pass; move to `?flags=<name>` / `scenery` / Ultra |
| `blossom-drift` | **on** | render | Noisy/High-only scenery pass; move to `?flags=<name>` / `scenery` / Ultra |
| `brash-ice` | **on** | render | Noisy/High-only scenery pass; move to `?flags=<name>` / `scenery` / Ultra |
| `caldera-glow` | **on** | render | Noisy/High-only scenery pass; move to `?flags=<name>` / `scenery` / Ultra |
| `canopy-mist` | **on** | render | Noisy/High-only scenery pass; move to `?flags=<name>` / `scenery` / Ultra |
| `canyon-shimmer` | **on** | render | Noisy/High-only scenery pass; move to `?flags=<name>` / `scenery` / Ultra |
| `chord-drive` | **on** | page | Sub-orbital ballistic Tier-4 craft; demote to opt-in |
| `cirrus-wisps` | **on** | render | Noisy/High-only scenery pass; move to `?flags=<name>` / `scenery` / Ultra |
| `cliff-spray` | **on** | render | Noisy/High-only scenery pass; move to `?flags=<name>` / `scenery` / Ultra |
| `cloud-glory` | **on** | render | Noisy/High-only scenery pass; move to `?flags=<name>` / `scenery` / Ultra |
| `coastal-surf` | **on** | render | Noisy/High-only scenery pass; move to `?flags=<name>` / `scenery` / Ultra |
| `coriolis-hops` | **on** | page | Rotating-frame preview gauge; demote to opt-in |
| `diamond-dust` | **on** | render | Noisy/High-only scenery pass; move to `?flags=<name>` / `scenery` / Ultra |
| `dune-saltation` | **on** | render | Noisy/High-only scenery pass; move to `?flags=<name>` / `scenery` / Ultra |
| `echo-stones` | **on** | page + render | M2 resonance monoliths; re-enable cleanly under `#5375` monolith framing |
| `endcap-veil` | **on** | render | Noisy/High-only scenery pass; move to `?flags=<name>` / `scenery` / Ultra |
| `expedition-journal` | **on** | page | Secondary odometer HUD; demote to `?flags=expedition-journal` (`-16.4 kB` gz) |
| `field-guide` | **on** | page | Secondary guide drawer; demote to `?flags=field-guide` (`-17.6 kB` gz boot) |
| `field-journal` | **on** | page | Move off eager boot; keep lazy photo logbook (`KeyJ`) |
| `flight-autopilot` | **on** | page | Specialized autopilot HUD; lazy-attach only when Craft active (`-24.9 kB` gz) |
| `fog-bow` | **on** | render | Noisy/High-only scenery pass; move to `?flags=<name>` / `scenery` / Ultra |
| `galactic-band` | **on** | render | Noisy/High-only scenery pass; move to `?flags=<name>` / `scenery` / Ultra |
| `gear` | **on** | page + render | Premature M5 HUD (`#5374`); demote to `?flags=gear` |
| `gegenschein` | **on** | render | Noisy/High-only scenery pass; move to `?flags=<name>` / `scenery` / Ultra |
| `geothermal-plumes` | **on** | render | Noisy/High-only scenery pass; move to `?flags=<name>` / `scenery` / Ultra |
| `glacier-calving` | **on** | render | Noisy/High-only scenery pass; move to `?flags=<name>` / `scenery` / Ultra |
| `gorge-spraybows` | **on** | render | Noisy/High-only scenery pass; move to `?flags=<name>` / `scenery` / Ultra |
| `green-flash` | **on** | render | Noisy/High-only scenery pass; move to `?flags=<name>` / `scenery` / Ultra |
| `halo-sundogs` | **on** | render | Noisy/High-only scenery pass; move to `?flags=<name>` / `scenery` / Ultra |
| `hydro-skimmer` | **on** | page | River hydrofoil preview; demote to opt-in |
| `iceberg-drift` | **on** | render | Noisy/High-only scenery pass; move to `?flags=<name>` / `scenery` / Ultra |
| `lagoon-shafts` | **on** | render | Noisy/High-only scenery pass; move to `?flags=<name>` / `scenery` / Ultra |
| `langmuir-foam` | **on** | render | Noisy/High-only scenery pass; move to `?flags=<name>` / `scenery` / Ultra |
| `lenticular-caps` | **on** | render | Noisy/High-only scenery pass; move to `?flags=<name>` / `scenery` / Ultra |
| `live-presence` | **on** | page | Unfinished M4 presence (`#4852` demo explorers); demote until real DO server |
| `lunar-moonbow` | **on** | render | Noisy/High-only scenery pass; move to `?flags=<name>` / `scenery` / Ultra |
| `migration-flocks` | **on** | page + render | M3 seasonal sky flocks; keep opt-in until GPU-budgeted (`#4853`) |
| `nacreous-clouds` | **on** | render | Noisy/High-only scenery pass; move to `?flags=<name>` / `scenery` / Ultra |
| `noctilucent-clouds` | **on** | render | Noisy/High-only scenery pass; move to `?flags=<name>` / `scenery` / Ultra |
| `oneill-mirror-glint` | **on** | render | Noisy/High-only scenery pass; move to `?flags=<name>` / `scenery` / Ultra |
| `overview-plants` | **on** | page | M3 arch cover pass; keep opt-in until GPU-budgeted on mobile/laptop |
| `parhelic-circle` | **on** | render | Noisy/High-only scenery pass; move to `?flags=<name>` / `scenery` / Ultra |
| `physical-artifacts` | **on** | page + render | M2 river bottles & wind chimes; demote to opt-in (`?flags=`) |
| `rim-ascender` | **on** | page | Rim barometric telemetry bridge; demote to opt-in |
| `ring-atlas` | **on** | page | Move off eager boot to lazy drawer/Explore trigger (`-14.1 kB` gz boot) |
| `ring-minimap` | **on** | page | Secondary cross-section HUD; demote to `?flags=ring-minimap` |
| `ring-thermals` | **on** | page | Variometer HUD & thermal overlay; demote to opt-in / soaring |
| `river-rapids` | **on** | render | Noisy/High-only scenery pass; move to `?flags=<name>` / `scenery` / Ultra |
| `salt-mirage` | **on** | render | Noisy/High-only scenery pass; move to `?flags=<name>` / `scenery` / Ultra |
| `sand-devils` | **on** | render | Noisy/High-only scenery pass; move to `?flags=<name>` / `scenery` / Ultra |
| `sea-phosphor` | **on** | render | Noisy/High-only scenery pass; move to `?flags=<name>` / `scenery` / Ultra |
| `sea-smoke` | **on** | render | Noisy/High-only scenery pass; move to `?flags=<name>` / `scenery` / Ultra |
| `shared-edits` | **on** | page | M4 `/w/` shared edit sync; keep opt-in until M4 server ships |
| `shared-world-sync` | **on** | page | M4 `/w/` async sync; keep opt-in until M4 server ships |
| `signal-cairns` | **on** | page + render | M2 opt-in tool; lazy-launch from Explore/Tools instead of eager bare boot |
| `sky-living-artefact-signals` | **on** | page + render | Living-artefact sky macro-signals; demote to opt-in / Ultra |
| `sky-rainbow` | **on** | render | Noisy/High-only scenery pass; move to `?flags=<name>` / `scenery` / Ultra |
| `sound-mixer` | **on** | page | Power-user stem mixer; demote to `?flags=sound-mixer` (`-12.8 kB` gz) |
| `summit-alpenglow` | **on** | render | Noisy/High-only scenery pass; move to `?flags=<name>` / `scenery` / Ultra |
| `sun-glitter` | **on** | render | Noisy/High-only scenery pass; move to `?flags=<name>` / `scenery` / Ultra |
| `sun-pillars` | **on** | render | Noisy/High-only scenery pass; move to `?flags=<name>` / `scenery` / Ultra |
| `system-space` | **on** | page + render | M6 orbital/star-chart dock; demote to `?flags=system-space` |
| `tangent-halo` | **on** | render | Noisy/High-only scenery pass; move to `?flags=<name>` / `scenery` / Ultra |
| `terminator-weather` | **on** | page + render | Heavy `1,925L` terminator microclimate pass; demote to opt-in / Ultra |
| `transit` | **on** | page + render | Tube/rim transit selector; demote to `?flags=transit` (or lazy Explore) |
| `twilight-arch` | **on** | render | Noisy/High-only scenery pass; move to `?flags=<name>` / `scenery` / Ultra |
| `upper-sprites` | **on** | render | Noisy/High-only scenery pass; move to `?flags=<name>` / `scenery` / Ultra |
| `valley-mist` | **on** | render | Noisy/High-only scenery pass; move to `?flags=<name>` / `scenery` / Ultra |
| `volcanic-embers` | **on** | render | Noisy/High-only scenery pass; move to `?flags=<name>` / `scenery` / Ultra |
| `water-caustics` | **on** | render | Noisy/High-only scenery pass; move to `?flags=<name>` / `scenery` / Ultra |
| `world-lab` | **on** | page | Developer/preset lab; demote to `?flags=world-lab` |

### 5.4 Candidate Delete (33 flags: Earth Creatures, Duplicate Passes & 9-Line Aliases)

| Flag | Current Default | Read by | Action / Rationale |
| --- | --- | --- | --- |
| `canopy-spores` | off | render | Redundant pollen/spores pass covered by `micro-life` |
| `canyon-swifts` | off | render | Earth animals (swifts); contradicts ring-native life (`2026-12-08-life-native-to-the-ring`) |
| `circumzenithal-arc` | off | render | Already drawn inside `sun-pillars` |
| `cloud-lightning` | off | render | Duplicate lightning pass covered by `weather` |
| `eclipse-corona` | off | render | Duplicate eclipse corona covered by `sky-delighters` |
| `galactic-rift` | off | render | Duplicate pass of `galactic-band` |
| `ice-halo` | off | render | Duplicate pass of `halo-sundogs` (`packages/render/src/ice-halo`) |
| `kelp-forest` | off | render | Earth flora (`kelp-forest`); contradicts ring-native life decision |
| `lagoon-manta` | off | render | Earth animals (manta rays); contradicts ring-native life decision |
| `lagoon-turtles` | off | render | Earth animals (sea turtles); contradicts ring-native life decision |
| `meadow-butterflies` | off | render | Earth animals (butterflies); contradicts ring-native life decision |
| `meadow-fireflies` | off | render | Duplicates `micro-life` fireflies/butterflies; redundant Earth fauna pass |
| `noctilucent` | off | render | Duplicate pass (`787L`) of `noctilucent-clouds` (`1355L`) |
| `ocean-albatross` | off | render | Earth animals (albatross); contradicts ring-native life decision |
| `ocean-dolphins` | off | render | Earth animals (dolphins); contradicts ring-native life decision |
| `ocean-spouts` | off | render | Earth animals (whales); contradicts ring-native life decision |
| `reef-jellyfish` | off | render | Earth marine fauna (jellyfish); contradicts ring-native life decision |
| `reef-shoals` | off | render | Earth fish/manta shoals; contradicts ring-native life decision |
| `rim-meteors` | off | render | Duplicate meteors covered by `sky-delighters` |
| `river-dragonflies` | off | render | Earth insects (dragonflies); contradicts ring-native life decision |
| `shader-debug-depth` | off | render | 9-line alias wrapper; already exposed inside `shader-debug` |
| `shader-debug-distance` | off | render | 9-line alias wrapper; already exposed inside `shader-debug` |
| `shader-debug-normals` | off | render | 9-line alias wrapper; already exposed inside `shader-debug` |
| `shore-glow` | off | render | Duplicate pass (`890L`) of `sea-phosphor` (`1549L`) |
| `sky-flocks` | off | render | Earth bird flocks; duplicates `migration-flocks` |
| `snow-squalls` | off | render | Duplicate snow pass covered by `weather` |
| `solar-corona` | off | render | Duplicate eclipse solar corona covered by `sky-delighters` |
| `subsun-glint` | off | render | Duplicate pass (`1096L`) of `sun-pillars` / `subsun-glitter` |
| `subsun-glitter` | off | page + render | Duplicate M3 pass (`1263L`) of `sun-pillars` |
| `sun-shafts` | off | render | Duplicate crepuscular light shafts covered by `atmo-hifi` |
| `thermal-eagles` | off | render | Earth birds (eagles); contradicts ring-native life decision |
| `valley-inversion` | off | render | Duplicate pass (`1446L`) of `valley-mist` (`1270L`) |
| `zodiacal-band` | off | render | Duplicates `twilight-arch` + `gegenschein` |

### 5.5 Graduate Next under Accepted Tracks (`#5375` & `#5378`) (11 flags)

| Flag | Current Default | Read by | Action / Rationale |
| --- | --- | --- | --- |
| `first-lap` | off | page | Phase 2 `#5375` graduate: cairn-started ring lap wonder goal |
| `habitat-lights` | off | render | Phase 1 `#5375` graduate: nocturnal settlement glow on horizon (G-checked) |
| `hero-landmarks` | off | render | Phase 1 `#5375` graduate: guaranteed first-sight monolith/ruin sightline |
| `lore-decoder` | **on** | page + render | M3/M4 Builders lore & inscriptions (`#5375`); surface near monoliths instead of bare Dock button |
| `ring-repairs` | off | page | M4 `#5375` progression: shared ring fault discovery & repairs |
| `seed-carrying` | off | page | M3/M4 `#5375` progression: tree seed gathering & arch-visible groves |
| `signal-fires` | off | page + render | M4 `#5375` progression: warm beacons visible along the arch |
| `ui-survey-callouts` | off | page | Phase 2 `#5378` integrate: HTML-in-Canvas projected survey callouts |
| `vista-hunts` | off | page | Phase 2 `#5375` graduate: quiet daily photographic discovery goal |
| `waypoints` | off | page | Calm compass/landmark pins supporting `#5375` discovery loop |
| `world-screens` | off | page + render | Phase 1 `#5378` graduate: 3D Ring Atlas tablet & cockpit HTML-in-Canvas screens |

### 5.6 Keep Opt-In (95 flags: Hardware, Dev, M4–M6, Showcase & Lazy Tools)

| Flag | Current Default | Read by | Action / Rationale |
| --- | --- | --- | --- |
| `agent-explorer` | off | page | Opt-in AI Explorer companion & perception lens |
| `arch-lens` | off | page | Opt-in geometric triangulation reticle |
| `arch-sightlines` | off | page | Opt-in overhead landmark sightlines (`O`) |
| `arch-sunbeams` | off | page + render | Opt-in crepuscular sunbeams pass |
| `arch-telescope` | off | page + render | Opt-in `.` arch telescope |
| `audio-compass` | off | page | Opt-in spatial audio compass |
| `biome-scanner` | off | page | Opt-in Shift+J field instrument |
| `boost-overdrive` | off | page | Opt-in craft Mach overdrive HUD |
| `boost-router` | off | page | Opt-in craft power/boost pip router |
| `builders-gate` | off | page + render | M6 Builders inter-ring portal |
| `building` | off | page + render | Lazy bare-dock M2 Build tool (`Shift+B`) |
| `chord-arc` | off | page + render | Opt-in 3D chord-drive trajectory ribbon |
| `cloud-virga` | off | render | Opt-in distant rain-curtain virga pass |
| `copy-snapshots` | off | page | Dev/fallback message-port snapshot copy mode |
| `craft-boost-gates` | off | page + render | Opt-in airborne boost-ring courses |
| `craft-ghost` | off | page + render | Opt-in PB & Ring-Champion ghost replay (`Shift+R`) |
| `craft-slipstream` | off | page + render | Opt-in wingtip slipstream ribbons |
| `craft-sonic-cone` | off | page + render | Opt-in Mach vapor condensation cones |
| `cylinder-cityglow` | off | render | Closed-cylinder night cityglow (auto-activates inside O’Neill caps) |
| `cylinder-light-sources` | off | page | Opt-in closed-cylinder physical light sources |
| `debug-grid` | off | render | Dev test-pattern ground grid |
| `digging` | off | page + render | Lazy bare-dock M2 Dig tool (`Q`) |
| `eclipse-watch` | off | page | Opt-in eclipse & solar-day predictor HUD |
| `expedition-loop` | off | page | Opt-in progression drawer (evaluate merge into `#5375`) |
| `explorer-avatars` | off | page + render | Opt-in M4 3D remote explorer & agent avatars |
| `fast-travel` | off | page | Opt-in waypoint warp (`Alt+Shift+2`) |
| `field-notes` | off | page | Opt-in photo-mode AI/rule field captions |
| `flight-deck` | off | page | Opt-in flight cockpit telemetry deck |
| `flight-stick` | off | page | Opt-in HOTAS / flight stick axis bindings |
| `flight-trials` | off | page | Opt-in time-trial courses |
| `fly` | off | sim | Opt-in sim start in fly mode |
| `flythrough-tours` | off | page | Opt-in curated sightseeing tours |
| `follow-migration` | off | page | Opt-in seasonal herd tracking (`#4853`) |
| `habitat-telemetry` | off | page | Opt-in O’Neill / Ringworld physics pill |
| `hdr-sky` | off | page | Opt-in extended dynamic range sky (hardware-dependent) |
| `hdr-test-pattern` | off | page | Dev HDR calibration test pattern |
| `hull-walk` | off | page + render | Opt-in undercroft hull-walk mag-boots mode |
| `interaction-v2` | off | page | Experimental drag-first trackpad & double-Space fly |
| `landing-beacons` | off | page + render | Opt-in landing-zone flatness beacons |
| `magic-window` | off | page | Phone gyroscope look mode (`?look=window`) |
| `mcp-connect` | off | page | Opt-in Invite an AI Agent modal |
| `meteor-shower` | off | page + render | Opt-in meteoroid shower showcase |
| `midi-instruments` | off | page | Opt-in WebMIDI echo-stone keyboard |
| `next-overlook` | off | page | Opt-in `G` overlook cycle button |
| `offline-cache` | off | page | Opt-in 32 MiB static-asset offline cache |
| `oneill-cylinder` | off | page | Opt-in O’Neill cylinder preset switcher |
| `orbital-relays` | off | page + render | M6 orbital relay constellation |
| `outpost-radio` | off | page | Opt-in 118-136 MHz relay audio receiver |
| `perf-profiler` | off | page | Dev live 300-frame sparkline & GPU profiler (`Alt+Shift+O`) |
| `pressure-governor` | off | page | Experimental automatic CPU-pressure downshift |
| `preview-fallback` | off | page | Canvas2D + WebAudio fallback on non-WebGPU browsers |
| `quick-jump` | off | page | Opt-in click-to-teleport (`T`) |
| `rim-aurora` | off | page + render | Opt-in magnetospheric rim-aurora ribbon showcase |
| `rim-launch-plumes` | off | page + render | M6 rim-port spacecraft launch plumes |
| `rim-lightning` | off | page + render | Opt-in rimwall calm sheet lightning |
| `rim-scanner` | off | page | Opt-in forward topographic curvature profiler |
| `rim-spires` | off | page + render | Opt-in Great Ring rimwall containment spires |
| `rim-wall-plumes` | off | page + render | M4/M6 rimwall condensation plumes |
| `ring-alerts` | off | page | Opt-in upcoming ring event notifications |
| `ring-codex` | off | page | Opt-in offline ring classes encyclopedia |
| `ring-of-the-day` | off | page | M4 `/day/<date>` daily seeded ring card |
| `ring-real-time` | off | page | Persistent real-time clock across visits (`#5322`) |
| `ringworld-flight` | off | page | Opt-in Great Ring & Ship flight showcase bundle |
| `scale-guide` | off | page | Opt-in overhead Earth/Moon scale comparator |
| `scenic-tour` | off | page | Opt-in 5-stop guided scenic flyover |
| `sea-traffic` | off | render | Opt-in coastal sailing craft & wakes (needs M4/M6 lore choice) |
| `season-look` | off | page | Opt-in year-through-seasons terrain/tree tint sampler |
| `shader-debug` | off | page + render | Dev GPU buffer inspector (`Alt`/1-4) |
| `shadow-squares` | off | render | Opt-in Great Ring orbiting shadow-square curtain |
| `shared-directory` | off | page | M4 `/w/` active shared-worlds directory modal |
| `shelter-hearth` | off | page + render | M5 shelter hearth embers & smoke |
| `sky-arch-beacons` | off | page | M4 presence arch constellations (requires real backend) |
| `sky-patrol` | off | page | Opt-in soaring traffic & glint telemetry |
| `sky-riders` | off | page + render | Opt-in sky-rider flycycle patrols |
| `sky-trails` | off | page + render | Opt-in orbital cargo contrails |
| `soaring-hud` | off | page | Opt-in sailplane total-energy variometer HUD |
| `space-tethers` | off | page + render | M6 orbital space-elevator tether ribbons |
| `spin-horizon` | off | page | Opt-in artificial horizon & Coriolis G-load HUD |
| `star-compass` | off | page | Opt-in SVG heading rose HUD |
| `starship-docks` | off | page + render | M6 starship landing pads |
| `starship-hangar` | off | page | M6 hangar & craft deck |
| `starwell-beams` | off | page + render | Opt-in subterranean skylight azure beams |
| `survival` | off | page | Opt-in M5 survival vitals & hazards |
| `thermal-plumes` | off | page + render | Opt-in translucent thermal updraft spirals |
| `thermal-radar` | off | page | Opt-in 2D polar uplift radar |
| `ui-i18n` | off | page | Opt-in Options language selector (`EN/ES/FR/DE/JA`) |
| `ui-tool-dock` | off | page | Opt-in command & tool dock (`/`) |
| `warp-streaks` | off | page + render | Opt-in relativistic velocity star streaks |
| `webmcp` | off | page | Opt-in `navigator.modelContext` browser agent API |
| `wind-ribbons` | off | render | Opt-in 3D wind-streamline visualization pass |
| `wingtip-trails` | off | render | Opt-in glider condensation contrails |
| `world-file` | off | page | Opt-in `.arcward` local world export/import |
| `world-markings` | off | page + render | Lazy bare-dock M2 Draw markings tool (`KeyX`) |
| `worldgen-notable-features` | off | page | Dev notable-feature score markers |
| `year-scrub` | off | page | Opt-in full-year seasonal timelapse scrubber in Photo Mode |
