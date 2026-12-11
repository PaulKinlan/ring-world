# Arcward

*Arcward: the direction toward the arch. Working title until 2026-12-07 was "Ring World"; the repository is still named `ring-world`.*

A walkable, procedurally generated ringworld in the browser, built on WebGPU.
Every ring is unique, and rings live in a shared universe. The first goal is to make
the scale and grandeur of a ring feel real when you stand on it. Survival gameplay,
multiplayer (people joining the same worlds) and travel between rings come later, and
the architecture leaves room for them from the start.

[![Live WebGPU view in Arcward: sunlit hillside of magenta, violet, and gold forest overlooking a cobalt lake, volumetric clouds, and the towering Ringworld arch curving up across the sky](docs/images/arcward-hero.jpg)](https://arcward.app/r/delvor-furraszen/ba-bil/-2.5,1?look=15,-8&t=0.38)

*Live WebGPU screenshot captured in Chrome (`1600×900`, default settings) overlooking a lake valley on ring `delvor-furraszen` with the ringworld arch rising overhead — [open this view in Arcward](https://arcward.app/r/delvor-furraszen/ba-bil/-2.5,1?look=15,-8&t=0.38).*

**Status (2026-12-10):** M1 "Stand on the ring", M1.5 "It looks right", M1.6 "Something
to find" and the mobile first slice are done and live at <https://arcward.app>. M2 (digging,
craft, sound, 3D models) is closing. Next is M3 "The Living Ring", then M4 "Shared Worlds"
(decision `docs/decisions/2026-12-09-m3-living-ring-before-m4.md`). Later-milestone features
already exist behind `?flags=`, off by default. Work is split into tasks that agents pick up
as GitHub issues; see `AGENTS.md`.

## Start here

- **To try the game:** open <https://arcward.app>. Every feature that is not on by default
  is behind a flag: add `?flags=flag-hub` to any ring link and press `Shift+F` to switch flags
  live. Curated links are in `demos/m2-m6-showcase/README.md`.
- **To contribute (person or AI tool):** read `AGENTS.md`, then `docs/README.md` (how the
  docs are organised and how to find what is current). The coordination issue (#114) says
  what is claimed and what is free.
- **To understand the design:** `docs/design/README.md`, then the section you need.
- **To see what is planned:** `docs/plan/` (M1 plan and the M2 to M6 plan). Milestone order
  and scope changes are in `docs/decisions/`.

## Where things live

| Path | What it holds |
| --- | --- |
| `AGENTS.md` | Working rules for any person or AI tool that contributes: claiming, pull requests, merging. |
| `apps/web/` | The game page (boot, workers, flags in `apps/web/src/flags/`). |
| `apps/collector/` | The Cloudflare Worker: serves the page, takes telemetry, the admin API. |
| `packages/` | The engine, one package per concern (`core` contracts, `render`, `sim`, `worldgen`, ...). Each has its own `AGENTS.md`. |
| `tools/` | Repo tooling: checks, bench, logs, trace, models, MCP explorer. |
| `docs/design/` | The design doc, split by topic. Start at `docs/design/README.md`. |
| `docs/plan/` | Implementation plans: packages, contracts, milestones, waves. |
| `docs/tasks/` | One file per implementation task (the spec); each has a GitHub issue (the claim). |
| `docs/questions/` | One file per question for Paul, with options and a recommendation. |
| `docs/decisions/` | One short record per decision, with its status (proposed, accepted, superseded). |
| `docs/log/` | Work log: one file per session, `YYYY-MM-DD-topic.md`. GPU results in `docs/log/gpu/`. |
| `docs/ops/` | How the running system works: Cloudflare deploys, the admin API, the MCP server, the flag skeleton. |
| `docs/shaders/` | Notes on the WGSL shaders and their conventions. |
| `docs/reviews/` | Independent reviews of the project and how it is run. |
| `assets/` | Concept art, palettes and models, each with its source and prompt or script. |
| `demos/` | Small self-contained prototypes. Each has its own README saying what it proves. |

## Commands

```sh
pnpm install          # pnpm only; dependencies must be at least 24 days old (AGENTS.md rule 10)
pnpm dev              # the game at http://localhost:5173/, collector Worker in front
pnpm wb [pkg]         # package workbenches at /wb/<pkg>/
pnpm check            # what CI runs: repo checks + affected typecheck, lint, tests
pnpm tasks            # the task board from docs/tasks/ (--claims shows who holds what)
pnpm bench            # benchmarks (--gpu-check on a real GPU)
pnpm logs             # local telemetry (--remote for production, see docs/ops/admin.md)
```

## Feature flags

- Every flag, what it does and whether it is on by default is in
  [All feature flags](#all-feature-flags) at the end of this file. That table is generated
  from the code, so it is always current.
- Turn a flag on by adding `?flags=<name>` to any ring link, several with `?flags=a,b,c`;
  turn a default one off with `?flags=no-<name>`.
- No typing needed: the **Flags** button at the bottom left of the game (or `Shift+F`) opens
  a panel that lists every flag with its real on/off state. Click one to switch it; the
  page reloads on a short link that names only what differs from the defaults, so it is
  easy to share. `?flags=no-flag-hub` hides the button.
- Each page flag is one file, `apps/web/src/flags/<name>.ts`; render passes in
  `packages/render/src/<name>/pass.ts` can also be switched by name. `docs/ops/skeleton.md`
  explains how they work. Defaults are `SKELETON_DEFAULT_FLAGS` in
  `apps/web/src/skeleton/wire.ts`, plus any flag file with `defaultEnabled: true`.
- Added, renamed or removed a flag, or changed its `turnsOn`? Run
  `pnpm --filter @arcward/web flags:doc` and commit `README.md`. The web tests (and so
  `pnpm check`) fail while the table is out of date.

## Milestones

| Milestone | State | Plan |
| --- | --- | --- |
| M1 "Stand on the ring" | Done (closed with known perf issues) | `docs/plan/2026-12-08-implementation-plan.md` |
| M1.5 "It looks right", M1.6 "Something to find", mobile first slice | Done, on by default | same, and `docs/design/33-visual-target.md` |
| M2 digging, craft, sound, 3D models | Closing | `docs/plan/2026-12-09-future-milestones.md` section 2 |
| M3 "The Living Ring" | Next | same, section 3 |
| M4 "Shared Worlds" | After M3 | same, section 4 |
| M5 survival, M6 beyond the ring | Later; flag-only work | same, sections 5 and 6 |

## All feature flags

<!-- flags-doc:start (generated by `pnpm --filter @arcward/web flags:doc`; do not edit by hand) -->

261 flags, 123 on by default. "On" flags run with a bare link; turn one off with
`?flags=no-<name>`. Turn an "off" flag on with `?flags=<name>` (several: `?flags=a,b,c`).
"Read by" says where the name is checked: `page` is a file in `apps/web/src/flags/`,
`render` is a pass in `packages/render/src/<name>/pass.ts`, `sim` is the simulation worker.

| Flag | Default | What it does | Read by |
| --- | --- | --- | --- |
| `a11y-settings` | off | Live Accessibility & Comfort HUD settings (75-200% UI scale, high-contrast scrim, reduced motion, caption size & channel gains) | page |
| `agent-explorer` | off | Live in-world autonomous AI Explorer companions (Scout/Surveyor/Glider), 17x17 Perception Lens & Jump-to-Agent HUD (Alt+Shift+G) | page |
| `airglow-limb` | **on** | Nocturnal Orbital Airglow Limb (render pass) | render |
| `alpine-spindrift` | **on** | High-altitude summit snow-spindrift banners & windblown ice-crystal plumes (render pass) | render |
| `ambient-mixer` | off | Live 5-stem environmental audio mixer (Wind, Water, Fauna, Chimes, Glider) with gain sliders, Solo/Mute & Reset (Alt+Shift+]) | page |
| `anticrepuscular-rays` | **on** | Converging Anti-Crepuscular Twilight Sky Rays (render pass) | render |
| `app-atlas-store` | **on** | Persist each ring atlas locally in IndexedDB between visits | page |
| `app-sector-link-landing` | **on** | Land sector links and bare ring links 50-300 m in front of the sector best notable feature, facing it | page |
| `arch-earthshine` | **on** | Ring-Arch Opposite-Wall Nocturnal Archlight Sky Bounce (render pass) | render |
| `arch-lens` | off | Survey Reticle Inspector & Geometric Triangulation of Arch Ridges, Antipode Arcs & Rim Walls (Alt+Shift+X) | page |
| `arch-optics` | **on** | Additive overhead Ringworld Arch atmospheric & optical realism (render pass) | render |
| `arch-sightlines` | off | Overhead ring-arch landmark callouts, gaze readout, and shadow-square sightlines (O) | page |
| `arch-sunbeams` | off | Volumetric crepuscular sunbeams & terminator light shafts along the Ringworld star vector (Alt+Shift+B) | page + render |
| `atmo-hifi` | **on** | Hillaire multi-scattering atmosphere, froxel haze, light shafts, and sky light (replaces M1 sky and atmosphere) | page + render |
| `audio-ambience` | **on** | Procedural AudioWorklet wind, thin-air attenuation, submersion muffling, and shoreline water ambience | page |
| `audio-compass` | off | Spatial Audio Compass cardinal ear-cons, stereo landmark ping bell & airborne glide variometer (Alt+Shift+8) | page |
| `audio-director` | **on** | Unified shared-context AudioDirector, ring-seeded generative ambient music blooms & WCAG AcousticCueBus captions (Alt+Shift+D mute) | page |
| `audio-soundscape` | **on** | Procedural AudioWorklet rim shear, upper-slab air, cave & canyon acoustics, spatial water/waterfalls, living canopy/chorus, craft slipstream, shadow-edge stillness, and directional captions | page |
| `audio-stings` | **on** | Ring-seeded procedural earned-moment stings (discovery, dawn after night, first high-ground arch view) with zero idle background CPU | page |
| `axial-beams` | **on** | O'Neill Cylinder Window-Strip Mirror Sunbeams & Axial Light Curtains (render pass) | render |
| `banner-clouds` | **on** | Summit Lee-Side Orographic Banner Cloud Plumes (render pass) | render |
| `biome-scanner` | off | Live terrain, climate, biome, and local native species field instrument (Shift+J) | page |
| `blossom-drift` | **on** | Wind-swept forest blossom petals & golden leaf drift (render pass) | render |
| `boost-overdrive` | off | Flight boost overdrive capacitor, Mach telemetry, Q/E barrel-roll evade, R Split-S reversal & overdrive HUD | page |
| `boost-router` | off | Pulse-Boost Ship & Arcward Flycycle Power/Boost Pip Router HUD (Alt+Shift+J) | page |
| `brash-ice` | **on** | Proglacial lagoon & fjord floating brash-ice & ice-pancake floes (render pass) | render |
| `builders-gate` | off | M6 Builders' Inter-Ring Jump Gate & gravitational-lensed wormhole portal overhead | page + render |
| `building` | off | Modular snap-grid shelter construction, enclosed shelter detection, and live GPU BuildingPass sync (Shift+B) | page + render |
| `caldera-glow` | **on** | Volcanic Caldera Magma-Fissure & Vent Glow (render pass) | render |
| `canopy-mist` | **on** | Rising morning forest-canopy transpiration mist & sunlit woodland vapor wisps (render pass) | render |
| `canopy-spores` | off | Sunlit Woodland Golden Pollen & Dusk Forest Spores (render pass) | render |
| `canyon-shimmer` | **on** | Sunlit Badlands & Desert Red-Rock Thermal Heat-Haze Shimmer (render pass) | render |
| `canyon-swifts` | off | Wheeling cliff, karst-spire & canyon swift flocks (render pass) | render |
| `caves-lighting` | **on** | Skylight/starwell shafts, subterranean SDF enclosure lighting, and suit headlamp (Shift+C) inside caves | page + render |
| `chord-arc` | off | 3D luminous ballistic chord-drive trajectory ribbon, apex beacon & landing target ring (Alt+Shift+C) | page + render |
| `chord-drive` | **on** | Tier 4 Sub-Orbital Pulse / Ballistic Chord Drive above the air slab (KeyG lock, KeyH launch/abort) | page |
| `circumzenithal-arc` | off | High-Altitude Prismatic Circumzenithal Overhead Ice-Crystal Arc (render pass) | render |
| `cirrus-wisps` | **on** | High-Altitude Cirrus Mare's-Tail Ice-Crystal Wisps (render pass) | render |
| `class-atmosphere` | off | Per-class stellar colour temperature and atmospheric scattering profiles (D1 identity) | page |
| `cliff-spray` | **on** | Wind-whipped coastal sea-cliff spray & surf spindrift plumes (render pass) | render |
| `cloud-glories` | off | M3 high-altitude Pilot's Glory & anti-solar cloud-top fogbow | page + render |
| `cloud-glory` | **on** | Aviation anti-solar cloud glory & concentric Mie diffraction corona (render pass) | render |
| `cloud-lightning` | off | Distant Thunderhead Intra-Cloud Sheet Glow & Soft Anvil Illumination (render pass) | render |
| `cloud-virga` | **on** | Distant rain-curtain virga & sunlit cloudburst squall shafts (render pass) | render |
| `coastal-surf` | **on** | Procedural Shoreline Breaking Surf & Sunlit Sea-Spray Mist (render pass) | render |
| `compat-request` | off | A check, only after full WebGPU has failed, of whether this machine could run the simpler compatibility kind of WebGPU; the answer is recorded and the help panel says so | page |
| `contextual-hud` | **on** | Contextual auto-show HUD declutter hiding dormant telemetry panels until relevant (Alt+Shift+K peek all) | page |
| `controls-guide` | **on** | Adaptive Quick-Reference Controls Guide (? / Shift+/) reacting to Keyboard, Touch, Gamepad, and A11y presets | page |
| `copy-snapshots` | off | Snapshots copied over message ports instead of shared memory | page |
| `coriolis-hops` | **on** | Coriolis hop physics preview & rotating-frame effective-gravity gauge (Alt+Shift+\ toggle, Alt+Shift+- hop preview) | page |
| `craft` | **on** | Personal craft tiers (Suit boost, Flycycle, Personal ship) and rotating-frame HUD | page + render |
| `craft-boost-gates` | off | Procedural airborne Flycycle & Ship valley boost-ring courses with live splits and CraftBoostGatesPass rendering | page + render |
| `craft-ghost` | off | Personal-Best & Ring-Champion ghost telemetry replay with live split-delta HUD and holographic wake beacon (Shift+R) | page + render |
| `craft-slipstream` | off | Wingtip slipstream ribbons & pulse-boost Mach shock rings for Flycycle & Personal Ship (Alt+Shift+S) | page + render |
| `craft-sonic-cone` | off | Procedural 3D Mach vapor condensation cones & glowing afterburner shock diamonds on boosting craft | page + render |
| `crash-replay` | **on** | Deterministic 30-second quantized input-ring crash replay capture (dev/preview attachment + Shift+Alt+R local copy) | page |
| `cylinder-cityglow` | off | O'Neill Interior Nocturnal Opposite-Strip City Glow & Axial-Hub Beacons (render pass) | render |
| `debug-grid` | off | Test pattern (render pass) | render |
| `diamond-dust` | **on** | Sunlit Frigid-Air Alpine Diamond-Dust Ice Crystal Sparkle (render pass) | render |
| `digging` | off | Live M2 interactive terrain digging, OPFS edit-log persistence, and DiggingPass mesh sync (Q carve/apply, Shift+Q HUD) | page + render |
| `dune-saltation` | **on** | Wind-Blown Golden Desert Dune-Crest Sand Saltation & Ridge Streamers (render pass) | render |
| `echo-stones` | **on** | Procedural Resonance Echo-Stones with 3D WebGPU monoliths, harmonic motifs, Tier 1 captions, press-to-play default, and OPFS persistence (KeyN) | page + render |
| `eclipse-corona` | off | Ringworld Shadow-Square Eclipse Diamond-Ring & Chromospheric Rim (render pass) | render |
| `eclipse-watch` | off | Shadow-plate eclipse & solar-day live predictor HUD with SVG ring-orbit diagram (Shift+E) | page |
| `ecology` | **on** | Whole-ring seasonal ecology simulation, GPU pollen/spore field pass, and Field Readout HUD (Shift+E) | page + render |
| `endcap-veil` | **on** | O'Neill Cylinder Long-Axis End-Cap Atmospheric Depth Veil & Axial-Hub Sunlight Halo (render pass) | render |
| `expedition-journal` | **on** | Live Explorer Odometer, per-ring Journey Milestones persisted in localStorage & 1-click Markdown Travelogue export (Alt+Shift+1) | page |
| `expedition-loop` | off | Unified Survey -> Lore -> Discoveries -> Traversal progression HUD (Glider, Suit, Flycycle, Ship + Sandbox toggle) | page |
| `explorer-avatars` | off | 3D instanced remote explorer & badged AI-Agent avatars with hideAgents filter (Alt+Shift+V) | page + render |
| `fast-travel` | off | Scenic Waypoint Warp & Express Transit: nearby coastline/peak/valley/spinward/O’Neill zero-g & opposite-strip swoop-warps plus personal bookmarks (Alt+Shift+2) | page |
| `fauna` | **on** | Procedural ring-native fauna steering (< 400 m), instanced wildlife rendering, and spatial calls | page + render |
| `field-guide` | **on** | Live naturalist & astrophysics field guide with contextual world phenomena and auto-discovery checklist (Alt+Shift+3) | page |
| `field-journal` | **on** | Private Expedition Field Journal & Ring-Scale Photo-Survey Logbook with OPFS/IDB storage (KeyJ) | page |
| `first-light` | **on** | Reactive first-30s arrival: dawn/eclipse timing, scenic arch vista framing, and auto-completing exploration prompt | page |
| `flag-hub` | **on** | Flags panel (Flags button or Shift+F): every flag with its real on/off state, switch any one, bundles, and a short link to share | page |
| `flight-autopilot` | **on** | Live Terrain-Following Cruise, Orbit Loiter & O’Neill Corridor Autopilot controls with instant manual override (Alt+Shift+=) | page |
| `flight-deck` | off | Interactive Flight & Boost Cockpit Telemetry Deck (Alt+Shift+F) | page |
| `flight-trials` | off | Flycycle & Ship time-trial courses with split gates, medals & PBs via Alt+Shift+T | page |
| `fly` | off | Start in fly mode instead of walking on the ground | sim |
| `flythrough-tours` | off | Curated multi-waypoint sightseeing tour loops across Great, Small, Bishop & O'Neill landmarks (Shift+Z) | page |
| `fog-bow` | **on** | High-Altitude Pearlescent Cloudbow / White Fogbow (render pass) | render |
| `four-tier-quality` | off | Smart integrated-GPU default (`medium` on Apple Silicon / laptops) and automatic `ultra -> high -> medium -> low` downshift on sustained GPU contention | page |
| `galactic-band` | **on** | Galactic Dust-Lane, Nebula Wisps & Deep-Space Starfield (render pass) | render |
| `galactic-rift` | off | Nocturnal Galactic Plane Star-Cloud Band & Dark Interstellar Dust Rift (render pass) | render |
| `gamepad-haptics` | **on** | Subtle Gamepad dual-rumble feedback for craft boost, touchdown, thermal updrafts & digging | page |
| `gear` | off | Survey lenses (Shift+V), pressurized rim suits, shelter beacons & relay repairs (Wave M5-C gear HUD) | page + render |
| `gegenschein` | **on** | Nocturnal Deep-Sky Gegenschein Antisolar Counterglow (render pass) | render |
| `geothermal-plumes` | **on** | Volcanic fumarole steam plumes & geothermal hot-spring vents (render pass) | render |
| `glacier-calving` | **on** | Tidewater glacier ice-cliff calving mist & brash-ice plumes (render pass) | render |
| `gorge-spraybows` | **on** | Sunlit gorge & cascade mist spray-bows (render pass) | render |
| `green-flash` | **on** | Sunset & Sunrise Atmospheric Dispersion Emerald Green Flash (render pass) | render |
| `habitat-lights` | off | Nocturnal settlement clusters, coastal harbor lights & ridgeway lanterns (render pass) | render |
| `habitat-telemetry` | off | Live O'Neill Cylinder gravity/microgravity/end-cap/strip & Ringworld AGL/speed/Level-5 region telemetry pill (Alt+Shift+Y) | page |
| `halo-sundogs` | **on** | 22-degree solar ice halo, twin prismatic parhelia (render pass) | render |
| `hero-landmarks` | off | Instanced 3D hero landmark & dusk waypoint beacon (render pass) | render |
| `hydro-skimmer` | **on** | River hydro-skimmer hydrofoil lift physics, rim-cascade glider handoff preview & foil audio cues (Alt+Shift+Home toggle, Alt+Shift+/ skim preview) | page |
| `ice-halo` | off | Physical 22-degree atmospheric ice-crystal halo & twin sundogs (render pass) | render |
| `iceberg-drift` | **on** | Floating tabular icebergs, sea-ice floes & turquoise underwater ice shelves (render pass) | render |
| `input-touch-and-drag-look` | **on** | Touch controls (left thumb moves, right thumb looks, buttons), mouse drag-to-look, keyboard look | page |
| `instant-class-switch` | **on** | Hot-swap ring classes in place via 1-9 or Keep view preserving elevation, look, and time | page |
| `interaction-v2` | off | Drag-first trackpad look (no single-click lock), double-tap Space fly, V auto-walk cruise, and subtle aim reticle | page |
| `kelp-forest` | off | Shallow-coast swaying giant kelp fronds & underwater canopy (render pass) | render |
| `keyboard-lock` | **on** | Locks Escape in Fullscreen + Pointer Lock so quick Esc taps open Options without exiting Fullscreen | page |
| `lagoon-manta` | off | Gliding subsurface shallow-lagoon manta rays & reef schools (render pass) | render |
| `lagoon-shafts` | **on** | Sunlit coral-atoll & lagoon underwater light shafts (render pass) | render |
| `lagoon-turtles` | off | Sunlit Turquoise Reef & Atoll Gliding Sea Turtles (render pass) | render |
| `landing-beacons` | off | Terrain flatness landing-zone beacons, approach glide-slope HUD, and sky-visible pad pillars (Shift+D) | page + render |
| `langmuir-foam` | **on** | Open-ocean wind-aligned Langmuir foam lanes & cresting whitecaps (render pass) | render |
| `lenticular-caps` | **on** | Layered Orographic Mountain-Peak Lenticular Cap Clouds (render pass) | render |
| `lighter-graphics-offer` | **on** | A card that offers lighter graphics when the frame rate stays low on high quality, and later visits that remember the answer | page |
| `live-presence` | **on** | Phase-2 live presence (/w/<ring>) via RingPresenceDO + Level-5 RegionShardDO 44 B binary poses, stealth default & AI Explorer toggle (Alt+Shift+P) | page |
| `living-explore` | off | Curated Living Explore game bundle (landmarks, Atlas, Survey, Audio, Photo Mode, A11y, Flag Hub, brisk traversal & Explore Modes drawer) | page |
| `lore-decoder` | off | Builders' script decoder panel, ring history, and site inscription study (Shift+L) | page + render |
| `lunar-moonbow` | **on** | Archlight & Nocturnal Moonbow (render pass) | render |
| `magic-window` | off | Magic window: on a phone, a "Look around" button makes the view follow the phone (a link with ?look=window shows it prominently) | page |
| `mcp-connect` | off | Invite an AI Agent modal (Alt+Shift+N) with copyable MCP config, Explorer prompt, WebMCP status & guardrails | page |
| `meadow-butterflies` | off | Daytime lowland meadow & cloud-forest fluttering butterfly swarms (render pass) | render |
| `meadow-fireflies` | off | Twilight meadow fireflies & daytime sunlit butterflies/pollen (render pass) | render |
| `meteor-shower` | off | Upper-atmosphere meteoroid entry streaks & plasma trails in dusk/umbra sky (Alt+Shift+M) | page + render |
| `micro-life` | **on** | GPU-driven instanced sunlit pollen, twilight bioluminescent fireflies, and wind-carried debris | page + render |
| `migration-flocks` | off | M3 seasonal sky-migration V-formations & high-altitude thermal flocks | page + render |
| `mobile-quality-tier` | **on** | Phones (or any device with the flag in the link) start at low quality, the canvas resolution adapts to the frame rate, and a missing WebGPU gets a full-screen message | page |
| `mobile-shell` | **on** | Phone mode: full screen, landscape lock, wake lock, no scroll or zoom (on by default on touch devices) | page |
| `models` | **on** | Instanced 3D ruins, stations, props, and craft models (when combined with craft) | page + render |
| `nacreous-clouds` | **on** | Iridescent Stratospheric Mother-of-Pearl Wave Clouds (render pass) | render |
| `next-overlook` | off | Cycle between spatially separated scenic overlooks via G or floating button | page |
| `noctilucent` | off | Electric-blue twilight noctilucent mesospheric clouds (render pass) | render |
| `noctilucent-clouds` | **on** | Deep-twilight electric-blue mesospheric noctilucent wave clouds (render pass) | render |
| `ocean-albatross` | off | Dynamic-soaring pelagic albatross (render pass) | render |
| `ocean-dolphins` | off | Breaching coastal dolphin pods & sunlit silver splash arcs (render pass) | render |
| `ocean-spouts` | off | Deep-ocean surfacing whale flukes & sunlit blow-spout mist plumes (render pass) | render |
| `offline-cache` | off | Bounded 32 MiB static-asset pre-warm cache (arcward-assets-v1) & tab-discard spot resume toast (Alt+Shift+Q) | page |
| `oneill-cylinder` | off | O’Neill cylinder Option A closed end-cap renderer & preset switcher (Island Three, Rama) | page |
| `oneill-mirror-glint` | **on** | O'Neill Cylinder 45° External Solar Mirror Specular Sky-Glint & Window-Mullion Light Bands (render pass) | render |
| `options-drawer` | off | Unified Options & Settings drawer (World & Visuals, Craft & Exploration, Audio & Captions, HUD & Comfort) plus Wave 1 core defaults | page |
| `orbital-relays` | off | M6 Orbital Relay Constellation, high-orbit traffic lanes & solar-mirror glints | page + render |
| `outpost-radio` | off | Procedural 118.0–136.0 MHz Ring relay/beacon receiver & SVG spectrum meter (Alt+Shift+R) | page |
| `overview-plants` | **on** | Living-world forest and biosphere colour cover on the sky arch (Tree of Life & Ecology) | page |
| `overview-skirt` | **on** | Low-cost overview-driven curved horizon skirt (render pass) | render |
| `parhelic-circle` | **on** | 360-degree Horizontal Ice-Crystal Parhelic Circle, ±120-degree Parhelia & 180-degree Anthelion Glow (render pass) | render |
| `perf-profiler` | off | Live 300-frame sparkline, p50/p95/p99 & >20ms hitch profiler, GPU pass bars, and JSON snapshot copy (Alt+Shift+O) | page |
| `photo-mode` | **on** | Cinematic Photo & Ring-Day Timelapse drawer, solar phase scrubber, framing guides & Postcard PNG export (Shift+P) | page |
| `photo-studio` | off | Cinematic Photo Studio & Postcard Capture: Rule-of-Thirds & Golden Spiral guides, solo lighting presets, aspect letterbox framing & stamped PNG export (Alt+Shift+9) | page |
| `physical-artifacts` | **on** | Deterministic river bottles and procedural wind chimes with OPFS persistence, 3D WebGPU pass, and spatial chime audio (KeyY) | page + render |
| `postcard` | off | One-click clean postcard PNG capture with optional address caption and link copy | page |
| `preview-fallback` | off | Interactive non-WebGPU Ringworld Preview & Acoustic Postcard Mode (Canvas2D panoramic arch horizon + procedural Web Audio soundscape) | page |
| `quick-jump` | off | Point-and-click quick-jump teleport to ground terrain or the overhead sky arch (T) | page |
| `reef-jellyfish` | off | Translucent shallow-lagoon moon-jellyfish blooms (render pass) | render |
| `reef-shoals` | off | Coastal shallow-lagoon fish shoals & gliding manta silhouettes (render pass) | render |
| `render-ambient` | **on** | Ambient occlusion (render pass) | render |
| `render-atmosphere` | **on** | Aerial perspective (render pass) | render |
| `render-clouds` | **on** | Volumetric clouds (render pass) | render |
| `render-ground-cover` | **on** | Procedural ground cover (render pass) | render |
| `render-hifi` | **on** | Full M1.5 visual stack umbrella (Hillaire atmosphere, PBR surfaces, shadows, water, reflections, trees, groundcover, clouds, ambient occlusion, micro-life, waterfalls, horizon skirt, sky delighters, TAA, and post) | page + render |
| `render-post` | **on** | Post-processing (render pass) | render |
| `render-reflections` | **on** | Screen-space reflections + octahedral sky-and-arch probe (render pass) | render |
| `render-shadows` | **on** | Terrain self-shadowing and cascaded shadow maps for trees, props and structures (render pass) | render |
| `render-sky` | **on** | Sky (render pass) | render |
| `render-terrain` | **on** | Terrain (render pass) | render |
| `render-trees` | **on** | Trees (render pass) | render |
| `render-water` | **on** | High-fidelity water (render pass) | render |
| `render-waterfalls` | **on** | High-fidelity waterfalls, rapids boost, and rim cascades (render pass) | render |
| `rim-ascender` | **on** | Rim-wall barometric atmosphere, vacuum sky-track & ascender telemetry bridge (Alt+Shift+' toggle, Alt+Shift+` 3-phase preview) | page |
| `rim-aurora` | off | High-altitude magnetospheric aurora curtains arcing above Ringworld rimwalls (Alt+Shift+A) | page + render |
| `rim-launch-plumes` | off | M6 Rim-Port spinward spacecraft launch plumes & high-altitude orbital ascent contrails | page + render |
| `rim-lightning` | off | Rimwall atmospheric sheet-lightning & calm storm swells behind WCAG 2.3.1 rate ceiling (Alt+Shift+E) | page + render |
| `rim-meteors` | off | Upper-atmosphere grazing rim meteors & ionized twilight bolides (render pass) | render |
| `rim-scanner` | off | Forward Topographic Cross-Section & Upward-Curvature Horizon Profiler (Alt+Shift+I) | page |
| `rim-spires` | off | Great Ring 1,600 km rim-wall containment buttresses, dredged spill-mountain spires & cloud caps | page + render |
| `rim-wall-plumes` | off | M4/M6 rim-wall orographic condensation plumes & end-cap vapor cascades | page + render |
| `ring-alerts` | off | Upcoming: a list of what is about to happen at the places you watch (eclipses, first light, season turns, storms) in your local time, with a button to set a waypoint | page |
| `ring-atlas` | **on** | Arcward World Atlas Featured Worlds launcher (Ringworld, O'Neill Option A/B, Rama, Shared /w/) & personal waypoint bookmarks (Alt+Shift+Z) | page |
| `ring-codex` | off | Offline encyclopedic field guide for ring classes, physical scales, and discovered landmarks (Alt+Shift+[) | page |
| `ring-minimap` | **on** | Live SVG Ringworld Orbital & O'Neill Cylinder Cross-Section Mini-Map with terminator zones, Option B 3+3 strips, radial 0g altitude & rim/end-cap bar (Alt+Shift+5) | page |
| `ring-of-the-day` | off | Today's ring card with a countdown, /day/<date> and /day/today links, and a calendar of past days with your atlas progress | page |
| `ring-thermals` | **on** | Ringworld thermal physics (terminator surfing, spire uplifts, rim cascades) and lift-variometer HUD (KeyL) | page |
| `ringworld-flight` | off | Great Ring & Pulse-Boost Ship flight showcase (Sky Riders, sonic cone, warp streaks, rim spires, space tethers, shadow squares, starship docks & flight HUDs) | page |
| `river-dragonflies` | off | Sunlit wetland & riverbank iridescent dragonfly darters (render pass) | render |
| `river-rapids` | **on** | Sunlit whitewater river-rapids foam & braided-delta current streaks (render pass) | render |
| `salt-mirage` | **on** | Sunlit salar & desert inferior heat-mirage sky-reflection pools (render pass) | render |
| `sand-devils` | **on** | Sunbaked desert dust devils & windblown sand-crest veils (render pass) | render |
| `scale-guide` | off | Interactive Scale Comparator sky overlay (Earth, 0.5 deg Moon, along-arch scale ticks) | page |
| `scenic-tour` | off | Cinematic 5-stop guided scenic flyover for Ringworlds & O’Neill Cylinders with instant player take-over (Alt+Shift+U) | page |
| `sea-phosphor` | **on** | Nocturnal bioluminescent shoreline & shallow-reef phosphorescence (render pass) | render |
| `sea-smoke` | **on** | Arctic fjord evaporation sea-smoke steam tendrils (render pass) | render |
| `sea-traffic` | off | Coastal sailing craft & Kelvin foam wakes (render pass) | render |
| `shader-debug` | off | Interactive shader-debug mode pill (1-4), pixel depth/normal probe, and GPU budget strip | page + render |
| `shader-debug-depth` | off | URL-flag entry point for `?flags=shader-debug-depth` (render pass) | render |
| `shader-debug-distance` | off | URL-flag entry point for `?flags=shader-debug-distance` (render pass) | render |
| `shader-debug-normals` | off | URL-flag entry point for `?flags=shader-debug-normals` (render pass) | render |
| `shadow-squares` | off | Great Ring Orbiting Shadow-Square Eclipse Curtain, Tether Filaments & Rim Twilight Glow (render pass) | render |
| `shared-directory` | off | Privacy-first active /w/ shared-worlds directory modal, AI Explorers badges & 1-click Join World (Alt+Shift+7) | page |
| `shared-edits` | **on** | Phase-3 shared-world digging & building optimistic delta sync, server rollback & AI edit filter (Alt+Shift+X, /w/ only) | page |
| `shared-world-sync` | **on** | Phase-1 shared-world async sync (/w/<ring>) for Cairns, Echo-Stones, World Markings, and Craft Ghosts with hideAgents toggle (silent on /r/) | page |
| `shelter-hearth` | off | M5 warm shelter hearth embers, rising smoke plumes & night-shelter beacon glow | page + render |
| `shore-glow` | off | Nocturnal Bioluminescent Shoreline Surf & Shallow-Lagoon Glow (render pass) | render |
| `signal-cairns` | **on** | Player-placed Trail Cairns and Signal Beacons with Tier 1 phrase wheel, OPFS persistence, waypoint tracking (KeyB), and live SignalCairnsPass rendering | page + render |
| `signal-fires` | off | Signal fires: light a fire where you stand, feed it, and see your fires in a list and as warm points on the arch (saved in this browser) | page + render |
| `sky-arch-beacons` | off | Ring-wide player presence beacons, sky-arch constellations, and opt-in privacy controls (KeyU); demo explorers until live presence ships | page |
| `sky-delighters` | **on** | Night-sky spectacles: sister rings, seeded shooting stars, and eclipse corona | page + render |
| `sky-flocks` | off | High-altitude soaring thermal bird flocks (render pass) | render |
| `sky-living-artefact-signals` | **on** | Living-artefact sky macro-signals on weathered, failing, and wrecked rings (station-keeping thrusters, rim vents, arch beacons, and artificial fault arcs) | page + render |
| `sky-patrol` | off | Soaring ring-sky flocks riding thermal updrafts, distant Ringwing sky-patrol traffic & glint telemetry (Shift+Y) | page |
| `sky-rainbow` | **on** | Physical 42-degree primary & 51-degree secondary double rainbow with supernumerary interference fringes (render pass) | render |
| `sky-riders` | off | Ring-Crested Sky-Rider flycycle patrols banking across habitable skies | page + render |
| `sky-trails` | off | Orbital cargo contrails & Sky-Glider vapor arcs curving along the Arch (Alt+Shift+L) | page + render |
| `snow-squalls` | off | Alpine & Glacial Wind-Sheared Snowfall Squall Curtains (render pass) | render |
| `soaring-hud` | off | Sailplane Total-Energy variometer bar, thermal-core centering hint, O’Neill low-g L/D ratio & cross-country best distance (Alt+Shift+6) | page |
| `solar-corona` | off | Arcward Shadow-Square Eclipse Solar Corona Helmet-Streamers & Diamond-Ring Chromosphere (render pass) | render |
| `sound-mixer` | **on** | Interactive live soundscape & acoustic mixer with per-bus sliders, mono fold-down, 1-click mute & acoustic environment badge (Alt+Shift+4) | page |
| `space-tethers` | off | Orbital space-elevator tether ribbons & climbing cargo light-pods anchored on highland stations | page + render |
| `spin-horizon` | off | Flycycle & Ship Artificial Horizon + Ringworld Coriolis Bank/G-Load HUD (Alt+Shift+H) | page |
| `star-compass` | off | Spinward / Anti-Spinward / Rimward / Solar & Arch Heading Rose HUD with SVG dial (Alt+Shift+C) | page |
| `starship-docks` | off | Grounded octagonal starship landing pads with holographic approach funnels on coastal promontories and plateaus | page + render |
| `starship-hangar` | off | Arcward Starship Hangar & Orbital Flight Deck: craft selector (Foot/Wing-Suit/Flycycle/Starship), Mach-cone & boost-overdrive telemetry, and orbital scenic jump bookmarks (Alt+Shift+;) | page |
| `starwell-beams` | off | Volumetric azure-cyan Starwell skylight & bioluminescent vent optical beams (Alt+Shift+W) | page + render |
| `subsun-glint` | off | High-Altitude Aviator's Subsun Specular Ice-Plate Mirror Reflection (render pass) | render |
| `subsun-glitter` | off | M3 high-altitude ice-cloud subsun & plate-crystal mirror pillar | page + render |
| `summit-alpenglow` | **on** | High-Peak Sunset & Sunrise Rose-Coral Alpenglow Atmospheric Halo (render pass) | render |
| `sun-glitter` | **on** | High-Altitude Ocean Sun-Glitter Sparkle Road (render pass) | render |
| `sun-pillars` | **on** | Ice-Crystal Vertical Sun Pillars, Circumzenithal Arc & Aviation Subsun (render pass) | render |
| `sun-shafts` | off | Dawn/Dusk crepuscular valley sun-shafts (render pass) | render |
| `surfaces` | **on** | PBR terrain surface materials (the hybrid surface material library in the terrain pass) (render pass) | render |
| `survival` | off | Opt-in survival vitals, thermal/hypoxia hazards, shelter respawn, and pack HUD (KeyB) | page |
| `system-space` | off | Rim-wall launch ports, whole-ring reveal orbital view, and Universe Star Chart (Shift+U) | page + render |
| `taa` | **on** | The temporal resolve (render pass) | render |
| `tangent-halo` | **on** | Solar Upper Tangent Arc & Circumscribed Ice Halo (render pass) | render |
| `terminator-weather` | **on** | Ringworld shadow-square terminator microclimates: dawn mist, dew glint, dusk cooling gusts, and directional captions | page + render |
| `thermal-eagles` | off | Thermal-circling broad-winged raptors (render pass) | render |
| `thermal-plumes` | off | Translucent rising spiral thermal updraft columns & lift wisps streamed to WebGPU (Shift+S) | page + render |
| `thermal-radar` | off | 2D polar/chord sweep radar of nearby Builder Spires, Waterfall Mist & Rim-Cascade uplifts (Alt+Shift+.) | page |
| `transit` | off | Under-floor tube & rim-wall transit selector (KeyZ), compressed 8-22 s journeys, and WCAG-safe shadow flicker HUD | page + render |
| `traversal-feel` | off | Brisk 4 m/s walk, Shift/touch 9.5–15 m/s sprint & strider, crisp braking, 120 ms coyote/jump buffer, variable-height jump arc, curb step-up, damped 25 m/s Free-Fly & reduced-motion-safe FOV | page |
| `twilight-arch` | **on** | Belt of Venus Antitwilight Arch & Zodiacal Light (render pass) | render |
| `ui-adaptive-scrim` | **on** | Adaptive HUD panel scrim opacity driven by local sky and sun illumination | page |
| `ui-atlas-and-waypoints` | off | Explore HUD: named survey readout + Mark, waypoint markers, discovery toast and atlas | page |
| `ui-mobile-layout` | **on** | Phone overlay: one Menu button, survey readout top centre, thumb zones clear | page |
| `ui-onboarding-and-privacy` | **on** | Arcward overlay with onboarding hints, survey reticle and telemetry notice | page |
| `ui-survey-callouts` | off | Diegetic HTML-in-canvas / projected world-space survey callout pins on ground and arch (KeyI) | page |
| `ui-tool-dock` | off | Command & Tool Dock (/) for 1-click access to active tools without corner pill clutter | page |
| `underground-caves` | **on** | Subterranean bioluminescent mineral/fungal cavern glow pass and dynamic CaveReverb acoustic coupling | page + render |
| `upper-sprites` | **on** | Nocturnal Mesospheric Red Sprites & Blue Jets (render pass) | render |
| `valley-inversion` | off | Dawn & dusk mountain-valley radiation fog sea (render pass) | render |
| `valley-mist` | **on** | Dawn/Dusk Low-Lying Valley & River-Basin Ground Mist (render pass) | render |
| `vista-hunts` | off | The day's vista hunt: a clue to a place and an hour, a hint while you frame it, and a stamped postcard when your photo solves it | page |
| `volcanic-embers` | **on** | Rising Volcanic Caldera Incandescent Embers & Ash Drift (render pass) | render |
| `warp-streaks` | off | Pulse-drive peripheral velocity speed-lines & relativistic boost overdrive star-streaks during high-speed flight | page + render |
| `water-caustics` | **on** | Shallow-Lagoon Sunlit Caustic Lattice Shimmer (render pass) | render |
| `waypoints` | off | Azimuth compass strip, 6 curated ring landmarks, Shift+M pins & adaptive ETA via Alt+Shift+, | page |
| `weather` | **on** | Synoptic weather telemetry HUD (Shift+W), live weather render bridge, and procedural rainfall & delayed thunder audio | page |
| `weather-coupled` | off | World-coupled living storms: 3D wind-slanted rain/snow/dust sheets, directional sheet lightning, storm-front horizon darkening, and wet-basin sheen | page |
| `weather-precip` | **on** | GPU rain streaks, snow crystals, desert dust sheets, wet-surface sheen, WCAG-safe lightning flashes, and synoptic barometer HUD | page + render |
| `web-pressure-signal` | off | Recording of the machine’s compute pressure (nominal to critical) once a second next to frame times, on desktop Chrome; it changes nothing on screen | page |
| `webmcp` | off | In-browser WebMCP (navigator.modelContext) agent perception, physics autopilot & Pause / Take Over pill (Alt+Shift+M) | page |
| `wind-ribbons` | off | 3D atmospheric wind-streamline & ridge-lift ribbon (render pass) | render |
| `wingtip-trails` | off | High-altitude glider & dirigible condensation contrails (render pass) | render |
| `world-file` | off | Options gains "Your world": save everything you have made to one .arcward file, and load one back (add to your world or replace it) | page |
| `world-lab` | **on** | World Lab (Alt+Shift+W): 1-click switcher for Open Ring, Island Three, Rama cylinders & worldgen profiles | page |
| `world-markings` | off | Discoverable surface markings, Stamp & Stencil Kit (KeyX), projected WebGPU decals, and private OPFS persistence | page + render |
| `worldgen-notable-features` | off | Debug post + score markers on notable features near the player | page |
| `zodiacal-band` | off | Nocturnal Zodiacal Light Cone, Ecliptic Dust Band & Gegenschein (render pass) | render |

<!-- flags-doc:end -->
