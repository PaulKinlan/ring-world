# M2–M6 Feature Showcase (`?flags=...)`

**The question:** Do Arcward's opt-in M2–M6 systems — personal flight & chord-drive, procedural audio soundscapes & stings, seasonal ecology & wildlife, subterranean caves & Builder inscriptions, maglev transit & shelter building, survival & field gear, and system-space orbital travel — compose cleanly behind `?flags=...` on top of M1.5 while holding Apple Metal 3 frame budgets, `<= 4,096 B` zero-import WAT/WASM startup limits, and zero cost when flags are off?

**How to run it:**
- **Production / Deployed:** Click any **`arcward.app`** link below in current desktop or mobile Chromium/WebGPU, or add `?flags=flag-hub` and press **`Shift+F`** anywhere on a ring to toggle flags live while keeping your current `/r/<ring>` coordinates.
- **Local (`pnpm dev`):** Replace `https://arcward.app` with `http://localhost:5173` (which also mounts the 6 interactive `/wb/` package workbenches via `apps/web/dev/workbenches.ts`).

**The answer:** **Yes — tier budgets hold across M2–M6 stacks with zero idle pass overhead.**
- **Apple Metal 3 (`3593c8d1`, `docs/log/2026-12-09-m2-m6-metal3-scoreboard.md`):**
  - **`laptop` (`1920x1080 low`):** Default `great-noon-walk__laptop` runs at **`2.812 ms` p50** (`p95 sum = 4.778 ms`) vs the **`8.0 ms`** GPU budget (`64.9%` headroom). Enabling **19 opt-in M2–M6 flags simultaneously** (`ref-into-the-ground__laptop_m2m6`) stays under `8.0 ms` (`3.691 ms` reported + `~0.78 ms` omitted `resolve + post` due to `GpuTimer.MAX_SEGMENTS = 32`, `~4.47 ms` estimated).
  - **`hero` (`2560x1440 high`):** Default `great-noon-walk__hero` runs at **`7.112 ms` p50** (`p95 sum = 7.823 ms`) vs **`12.0 ms`**; enabling all 19 M2–M6 flags stays at `~7.30 ms` estimated (`render.frame CPU p50 = 2.038 ms`).
  - **Dormant fast-skips & zero-idle overhead:** Opt-in passes (`digging`, `caves-lighting`, `underground-caves`, `craft`, `transit-ride`, `system-space`) skip `beginRenderPass` when inactive; `SystemSpacePass` active standalone Metal 3 cost was measured at `0.2760 ms` (`1080p p50`) / `0.3783 ms` (`1440p p50`). Known M1.5 hotspots (`#794` `gpu.prepass`, `#736` hero `gpu.resolve + gpu.post` / `gpu.reflections`, `#1577`/`#1578`/`#1579`) are tracked separately.
- **Zero-import WAT/WASM acceleration (`<= 4,096 B` synchronous module cap, `0-ULP` parity, `workerd`-safe TS fallback):**
  - `@arcward/noise` (`noise-tile.wasm` **`1,986 B`**, `noise-fractal.wasm` **`3,451 B`**): `65x65` 8-octave `fbm2Tile` **`3.63x`** isolated (`46.98x` vs Vite-transformed TS in Node `measureBudget`, `0.070 ms/tile`) and `ridged2Tile` **`3.94x`** isolated (`40.72x` normalized, `0.083 ms/tile`).
  - `@arcward/worldgen` `overview` (`overview-kernel.wasm` **`2,778 B`**): **`6.78x–20.67x`** across presets (`25.26 ms` vs `362.99 ms` on `16384x32` Great Ring).
  - `@arcward/worldgen` `water` (`water-ground-kernel.wasm` **`3,802 B`**): **`2.08x–2.52x`** isolated `buildTree` / `buildSubLattice` (`1.85x–2.76x` full-suite `generateWaterNetwork`).
  - `@arcward/light` (`light-kernel.wasm` **`4,052 B`**): **`1.58x–2.19x`** scalar calls and **`3.55x–6.43x`** on `1,024`-sample batches.
  - `@arcward/worldgen` `tree-of-life`: **`4.08x–8.04x`** (`generateTreeOfLife` `0.0440 ms` vs `0.3542 ms`).
  - Additional `<= 4,096 B` kernels active on `main`: `digging/surface-nets.wasm` (`4,087 B`), `ecology-step-kernel.wasm` (`2,645 B`), `caves-kernel.wasm` (`2,586 B`), `overview/plants-kernel.wasm` (`1,943 B`).

---

## 1. Curated M2–M6 `?flags=...` Bundles

Links below target `amber-hollow` (Tuned class) or `velvet-ridge` (Great Ring) with `flags=flag-hub,...` so **`Shift+F`** is always one keypress away (`http://localhost:5173/...` locally during `pnpm dev`).

| Showcase Bundle | Preset ID (`flag-hub`) | What Turns On | Production Link (`arcward.app`) | Local (`pnpm dev`) |
| --- | --- | --- | --- | --- |
| **Explore Flags Live** | — | Milestone Flag Explorer (`Shift+F`) preserving `/r/<ring>` position & view | [`flag-hub`](https://arcward.app/r/amber-hollow?flags=flag-hub) | [`localhost`](http://localhost:5173/r/amber-hollow?flags=flag-hub) |
| **Ruins + Craft (M2)** | — | Instanced 3D ruins (`models`) & Personal Ship / Flycycle (`craft`) facing ruins | [`models,craft`](https://arcward.app/r/amber-hollow/ba-bil/-519.436,-2.33?t=0.4&look=0,-4&class=tuned&flags=models,craft,flag-hub) | [`localhost`](http://localhost:5173/r/amber-hollow/ba-bil/-519.436,-2.33?t=0.4&look=0,-4&class=tuned&flags=models,craft,flag-hub) |
| **Models & Landmarks (M2)** | `m2-models-landmarks` | `render-hifi`, `models`, `craft`, `chord-drive`, `digging`, `arch-sightlines`, `audio-soundscape`, `audio-stings` | [`m2-models-landmarks`](https://arcward.app/r/amber-hollow?flags=render-hifi,models,craft,chord-drive,digging,arch-sightlines,audio-soundscape,audio-stings,flag-hub) | [`localhost`](http://localhost:5173/r/amber-hollow?flags=render-hifi,models,craft,chord-drive,digging,arch-sightlines,audio-soundscape,audio-stings,flag-hub) |
| **Chord Flight (M2)** | — | `craft`, `chord-drive`, `audio-soundscape`, `ring-thermals`, `sky-arch-beacons` | [`chord-flight`](https://arcward.app/r/amber-hollow?flags=craft,chord-drive,audio-soundscape,ring-thermals,sky-arch-beacons,flag-hub) | [`localhost`](http://localhost:5173/r/amber-hollow?flags=craft,chord-drive,audio-soundscape,ring-thermals,sky-arch-beacons,flag-hub) |
| **Living Ring (M3)** | `living-ring` | `fauna`, `weather`, `weather-precip`, `terminator-weather`, `caves-lighting`, `underground-caves`, `ecology`, `micro-life`, `ring-thermals`, `sky-delighters` | [`living-ring`](https://arcward.app/r/amber-hollow?flags=fauna,weather,weather-precip,terminator-weather,caves-lighting,underground-caves,ecology,micro-life,ring-thermals,sky-delighters,flag-hub) | [`localhost`](http://localhost:5173/r/amber-hollow?flags=fauna,weather,weather-precip,terminator-weather,caves-lighting,underground-caves,ecology,micro-life,ring-thermals,sky-delighters,flag-hub) |
| **Shared Worlds & Transit (M4)** | `shared-transit` | `transit`, `signal-cairns`, `echo-stones`, `world-markings`, `lore-decoder`, `building` | [`shared-transit`](https://arcward.app/r/velvet-ridge?class=great&flags=transit,signal-cairns,echo-stones,world-markings,lore-decoder,building,flag-hub) | [`localhost`](http://localhost:5173/r/velvet-ridge?class=great&flags=transit,signal-cairns,echo-stones,world-markings,lore-decoder,building,flag-hub) |
| **Caves, Lore & Markings (M4)** | — | `underground-caves`, `caves-lighting`, `lore-decoder`, `echo-stones`, `signal-cairns`, `world-markings`, `field-journal`, `physical-artifacts`, `transit` | [`m4-lore-caves`](https://arcward.app/r/velvet-ridge?class=great&flags=underground-caves,caves-lighting,lore-decoder,echo-stones,signal-cairns,world-markings,field-journal,physical-artifacts,transit,flag-hub) | [`localhost`](http://localhost:5173/r/velvet-ridge?class=great&flags=underground-caves,caves-lighting,lore-decoder,echo-stones,signal-cairns,world-markings,field-journal,physical-artifacts,transit,flag-hub) |
| **Survival + Survey Visor (M5)** | `survival-visor` | `survival`, `gear`, `building`, `digging`, `weather` | [`survival-visor`](https://arcward.app/r/amber-hollow?flags=survival,gear,building,digging,weather,flag-hub) | [`localhost`](http://localhost:5173/r/amber-hollow?flags=survival,gear,building,digging,weather,flag-hub) |
| **Full Field Showcase (M2–M6)** | `tonight-showcase` | `render-hifi`, `models`, `craft`, `digging`, `audio-stings`, `audio-soundscape`, `fauna`, `ecology`, `weather`, `weather-precip`, `terminator-weather`, `underground-caves`, `caves-lighting`, `transit`, `signal-cairns`, `echo-stones`, `lore-decoder`, `building`, `gear`, `survival` | [`tonight-showcase`](https://arcward.app/r/amber-hollow?flags=render-hifi,models,craft,digging,audio-stings,audio-soundscape,fauna,ecology,weather,weather-precip,terminator-weather,underground-caves,caves-lighting,transit,signal-cairns,echo-stones,lore-decoder,building,gear,survival,flag-hub) | [`localhost`](http://localhost:5173/r/amber-hollow?flags=render-hifi,models,craft,digging,audio-stings,audio-soundscape,fauna,ecology,weather,weather-precip,terminator-weather,underground-caves,caves-lighting,transit,signal-cairns,echo-stones,lore-decoder,building,gear,survival,flag-hub) |
| **System Space (M6 + HiFi)** | `system-space` | `system-space`, `render-hifi`, `atmo-hifi`, `audio-soundscape` (`Shift+U` orbital chart) | [`system-space`](https://arcward.app/r/amber-hollow?flags=system-space,render-hifi,atmo-hifi,audio-soundscape,flag-hub) | [`localhost`](http://localhost:5173/r/amber-hollow?flags=system-space,render-hifi,atmo-hifi,audio-soundscape,flag-hub) |
| **Comfort & Exploration (M5)** | — | `a11y-settings`, `quick-jump`, `next-overlook`, `instant-class-switch`, `postcard`, `ui-survey-callouts`, `ui-atlas-and-waypoints`, `ui-adaptive-scrim`, `ui-onboarding-and-privacy` | [`m5-comfort`](https://arcward.app/r/amber-hollow?flags=a11y-settings,quick-jump,next-overlook,instant-class-switch,postcard,ui-survey-callouts,ui-atlas-and-waypoints,ui-adaptive-scrim,ui-onboarding-and-privacy,flag-hub) | [`localhost`](http://localhost:5173/r/amber-hollow?flags=a11y-settings,quick-jump,next-overlook,instant-class-switch,postcard,ui-survey-callouts,ui-atlas-and-waypoints,ui-adaptive-scrim,ui-onboarding-and-privacy,flag-hub) |

---

## 2. Verified Hotkey Reference

Every binding below is verified against `apps/web/src/flags/*.ts`, `apps/web/src/*/boot.ts`, and `packages/ui/src/mount.ts`. Shifted feature shortcuts are explicitly guarded against unshifted gameplay keys, editable inputs, open `<dialog>`, and Clean View (`.aw-clean`). *(Note: unshifted **`KeyK`** opens the Share Link panel; there is no `Shift+K` binding.)*

| Shortcut | Flag / Feature | Action | Source (`origin/main`) |
| --- | --- | --- | --- |
| **`Shift+F`** | `flag-hub` | Open Milestone Flag Explorer & URL preset switcher | `apps/web/src/flag-hub/boot.ts` |
| **`Shift+V`** | `gear` | Cycle / toggle M5-C optical Survey Lens modes | `apps/web/src/gear/bridge.ts` |
| **`Shift+G`** | `gear` | Field Gear loadout / Signal Beacon / Relay kit | `apps/web/src/flags/gear.ts` |
| **`Shift+C`** | `caves-lighting` | Toggle suit headlamp inside caves (keeps `KeyC` crouch) | `apps/web/src/caves-lighting/boot.ts` |
| **`Shift+L`** | `lore-decoder` | Toggle Builders' Script Decoder panel (keeps `KeyL` thermals) | `apps/web/src/lore-decoder/boot.ts` |
| **`Shift+B`** | `building` | Toggle 5-part snap-grid Shelter Builder (keeps `KeyB` cairns/share) | `apps/web/src/building/boot.ts` |
| **`Shift+E`** | `ecology` | Toggle Seasonal Ecology Field Readout HUD | `apps/web/src/ecology/boot.ts` |
| **`Shift+W`** | `weather` | Toggle Synoptic Weather Telemetry HUD pill | `apps/web/src/weather/boot.ts` |
| **`Shift+U`** | `system-space` | Toggle Universe Star Chart modal (keeps `KeyU` arch beacons) | `apps/web/src/system-space/boot.ts` |
| **`Shift+Alt+R`** | `crash-replay` | Export 30s quantized input-ring trace to clipboard | `apps/web/src/flags/crash-replay.ts` |
| **`KeyF`** | Base movement | Toggle Fly mode (`Space` up, `C` down, `[` / `]` speed, `Shift` `10x`) | `packages/ui/src/panels/controls-hint/panel.ts` |
| **`KeyB`** | `signal-cairns` / `survival` / UI Share | Trail Cairn phrase wheel (`signal-cairns`), Pack HUD (`survival`), or Share Link | `apps/web/src/cairns/boot.ts`, `survival/boot.ts`, `packages/ui/src/panels/share/panel.ts` |
| **`KeyN`** | `echo-stones` | Open Echo-Stone resonance composer `<dialog>` | `apps/web/src/echo-stones/boot.ts` |
| **`KeyM` / `KeyR`** | Base UI Overlay / Survey Readout | Open Ring Picker & Tour switcher (`KeyM` also in mobile drawer) | `packages/ui/src/mount.ts`, `panels/survey-readout/panel.ts` |
| **`KeyK`** | Base UI Overlay | Open Share Link panel (`KeyK` in `PANEL_HOTKEYS` & mobile menu) | `packages/ui/src/mount.ts`, `panels/mobile-menu/panel.ts` |
| **`KeyT`** | Base UI Overlay / `quick-jump` | Open Time control (`KeyT`), or ground/arch teleport (`quick-jump`) | `packages/ui/src/mount.ts`, `apps/web/src/flags/quick-jump.ts` |
| **`KeyL`** | `ring-thermals` | Toggle Thermal Lift Variometer HUD | `apps/web/src/thermals/boot.ts` |
| **`KeyU`** | `sky-arch-beacons` | Open Arch Beacons / Presence sightline controls | `apps/web/src/presence/boot.ts` |
| **`KeyZ`** | `transit` | Toggle Maglev Transit Network `<dialog>` | `apps/web/src/transit/boot.ts` |
| **`KeyJ`** | `field-journal` | Open Expedition Field Journal | `apps/web/src/journal/boot.ts` |
| **`KeyY`** | `physical-artifacts` | Inspect river bottles / wind chimes & placement | `apps/web/src/artifacts/boot.ts` |
| **`KeyX`** | `world-markings` | Toggle Stamp & Stencil Kit modal | `apps/web/src/world-markings/boot.ts` |
| **`KeyO`** | `arch-sightlines` | Arch-sightline gaze readout & landmark callouts | `apps/web/src/flags/arch-sightlines.ts` |
| **`KeyG` / `KeyH`** | `chord-drive` / `next-overlook` | Target & launch Harmonic Chord-Drive (`KeyG`/`KeyH`), or cycle overlooks (`next-overlook`) | `apps/web/src/chord-drive/boot.ts`, `flags/next-overlook.ts` |
| **`KeyI`** | `ui-survey-callouts` | Toggle projected Survey Callout pins | `apps/web/src/survey-callouts/boot.ts` |
| **`KeyV`** | `scale-guide` | Toggle Earth/Moon ring-curvature scale guide (shifted `Shift+V` controls Survey Lens) | `apps/web/src/scale-guide/boot.ts` |
| **`1–9`** | `instant-class-switch` | Hot-swap ring presets (`tuned`, `small`, `great`, `orbital`, `bishop`, etc.) | `packages/ui/src/mount.ts`, `flags/instant-class-switch.ts` |
| **`H` / `` ` ``** | Base UI Overlay | `H` toggles Clean View (UI hidden); `` ` `` (Backquote) toggles Perf HUD | `packages/ui/src/mount.ts`, `panels/perf-hud/panel.ts` |

---

## 3. All 6 Interactive Package Workbenches (`/wb/`)

During local `pnpm dev`, `apps/web/dev/workbenches.ts` auto-discovers every `packages/*/workbench/*.html` page under `/wb/`:

| Package | Primary Route | Showcase & Individual Labs | Backing Directory |
| --- | --- | --- | --- |
| **Directory Index** | [`/wb/`](http://localhost:5173/wb/) | Auto-generated directory across all 6 packages | `apps/web/dev/workbenches.ts` |
| **`@arcward/render`** | [`/wb/render/`](http://localhost:5173/wb/render/) | `index.html`, `hifi.html`, `models.html`, `craft.html`, `sky.html`, `atmosphere.html`, `atmosphere-hifi.html`, `clouds.html`, `shadows.html`, `terrain.html`, `trees.html`, `groundcover.html`, `water.html`, `waterfalls.html`, `digging.html`, `fauna.html`, `weather.html`, `building.html`, `caves-lighting.html`, `world-markings.html`, `ambient.html`, `reflections.html`, `resolve.html`, `post.html`, `core.html`, `system-space.html` | `packages/render/workbench/` |
| **`@arcward/worldgen`** | [`/wb/worldgen/`](http://localhost:5173/wb/worldgen/) | `index.html`, `terrain.html`, `caves.html`, `ecology.html`, `fauna.html`, `features.html`, `lore.html`, `models.html`, `transit.html`, `tree.html`, `tree-of-life.html`, `water.html`, `weather.html` | `packages/worldgen/workbench/` |
| **`@arcward/ui`** | [`/wb/ui/all-panels.html`](http://localhost:5173/wb/ui/all-panels.html) | All 39 panels (`all-panels.html`), M3–M6 showcase tabs ([`/wb/ui/m3-m6.html`](http://localhost:5173/wb/ui/m3-m6.html)) & core M1 overlay ([`/wb/ui/index.html`](http://localhost:5173/wb/ui/index.html)), with `pagehide`/`pageshow` lifecycle cleanup & mount-error fallback | `packages/ui/workbench/` |
| **`@arcward/audio`** | [`/wb/audio/index.html`](http://localhost:5173/wb/audio/index.html) | Procedural AudioWorklet wind, hall/cave ambience, full soundscape, footsteps, weather rain/thunder, stings, fauna, building, transit, survival, system-space, craft, chimes & echo stones, with graceful fallback when `AudioContext` is unavailable | `packages/audio/workbench/` |
| **`@arcward/light`** | [`/wb/light/index.html`](http://localhost:5173/wb/light/index.html) | Star spectral temperature, limb darkening, terminator curvature & shadow-square optics | `packages/light/workbench/` |
| **`@arcward/noise`** | [`/wb/noise/index.html`](http://localhost:5173/wb/noise/index.html) | Procedural fBm, ridged multifractal, Voronoi & domain-warp field visualizer | `packages/noise/workbench/` |
