# Arcward

*Arcward: the direction toward the arch. Working title until 2026-12-07 was "Ring World"; the repository is still named `ring-world`.*

A walkable, procedurally generated ringworld in the browser, built on WebGPU.
Every ring is unique, and rings live in a shared universe. The first goal is to make
the scale and grandeur of a ring feel real when you stand on it. Survival gameplay,
multiplayer (people joining the same worlds) and travel between rings come later, and
the architecture leaves room for them from the start.

[![Live WebGPU view in Arcward: sunlit hillside of magenta, violet, and gold forest overlooking a cobalt lake, volumetric clouds, and the towering Ringworld arch curving up across the sky](docs/images/arcward-hero.jpg)](https://arcward.app/r/delvor-furraszen/ba-bil/-2.5,1?look=15,-8&t=0.38)

*Live WebGPU screenshot captured in Chrome (`1600×900`, default settings) overlooking a lake valley on ring `delvor-furraszen` with the ringworld arch rising overhead — [open this view in Arcward](https://arcward.app/r/delvor-furraszen/ba-bil/-2.5,1?look=15,-8&t=0.38).*

**Status (2026-12-14):** M1 "Stand on the ring", M1.5 "It looks right", M1.6 "Something
to find" and the mobile first slice are done and live at <https://arcward.app>. M2 (digging,
craft, sound, 3D models) is closing. M3 "The Living Ring" passed its exit gate on 2026-12-14
and is on by default at High quality (`docs/reviews/2026-12-11-m3-living-ring-exit-gate.md`).
Next is M4 "Shared Worlds" (decision `docs/decisions/2026-12-09-m3-living-ring-before-m4.md`). Later-milestone features
already exist behind `?flags=`, off by default. Work is split into tasks that agents pick up
as GitHub issues; see `AGENTS.md`.

## Start here

- **To try the game:** open <https://arcward.app>. Every feature that is not on by default
  is behind a flag: add `?flags=flag-hub` ([try Flag Hub on](https://arcward.app/?flags=flag-hub)
  · [off](https://arcward.app/?flags=no-flag-hub)) to any ring link and press `Shift+F` to switch
  flags live. Curated links are in `demos/m2-m6-showcase/README.md`.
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
pnpm check            # the repo gate: repo checks + affected typecheck, lint, tests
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
  easy to share. [`?flags=flag-hub`](https://arcward.app/?flags=flag-hub) turns the button on;
  [`?flags=no-flag-hub`](https://arcward.app/?flags=no-flag-hub) hides it.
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
| M3 "The Living Ring" | Done, on by default at High (exit gate passed 2026-12-14) | same, section 3 |
| M4 "Shared Worlds" | Next | same, section 4 |
| M5 survival, M6 beyond the ring | Later; flag-only work | same, sections 5 and 6 |

## All feature flags

<!-- flags-doc:start (generated by `pnpm --filter @arcward/web flags:doc`; do not edit by hand) -->

284 flags, 71 on by default. "On" flags run with a bare link; turn one off with
`?flags=no-<name>`. Turn an "off" flag on with `?flags=<name>` (several: `?flags=a,b,c`).
The **On** / **Off** links open `arcward.app` with that flag forced on or off.
"Read by" says where the name is checked: `page` is a file in `apps/web/src/flags/`,
`render` is a pass in `packages/render/src/<name>/pass.ts`, `sim` is the simulation worker.

| Flag | Default | Try | What it does | Read by |
| --- | --- | --- | --- | --- |
| `a11y-settings` | **on** | [On](https://arcward.app/?flags=a11y-settings) · [Off](https://arcward.app/?flags=no-a11y-settings) | Live Accessibility & Comfort HUD settings (75-200% UI scale, high-contrast scrim, reduced motion, caption size & channel gains) | page |
| `agent-explorer` | off | [On](https://arcward.app/?flags=agent-explorer) · [Off](https://arcward.app/?flags=no-agent-explorer) | Live in-world autonomous AI Explorer companions (Scout/Surveyor/Glider), 17x17 Perception Lens & Jump-to-Agent HUD (Alt+Shift+G) | page |
| `airglow-limb` | off | [On](https://arcward.app/?flags=airglow-limb) · [Off](https://arcward.app/?flags=no-airglow-limb) | Nocturnal Orbital Airglow Limb (render pass) | render |
| `alpine-spindrift` | off | [On](https://arcward.app/?flags=alpine-spindrift) · [Off](https://arcward.app/?flags=no-alpine-spindrift) | High-altitude summit snow-spindrift banners & windblown ice-crystal plumes (render pass) | render |
| `ambient-mixer` | off | [On](https://arcward.app/?flags=ambient-mixer) · [Off](https://arcward.app/?flags=no-ambient-mixer) | Live 5-stem environmental audio mixer (Wind, Water, Fauna, Chimes, Glider) with gain sliders, Solo/Mute & Reset (Alt+Shift+]) | page |
| `anticrepuscular-rays` | off | [On](https://arcward.app/?flags=anticrepuscular-rays) · [Off](https://arcward.app/?flags=no-anticrepuscular-rays) | Converging Anti-Crepuscular Twilight Sky Rays (render pass) | render |
| `app-atlas-store` | **on** | [On](https://arcward.app/?flags=app-atlas-store) · [Off](https://arcward.app/?flags=no-app-atlas-store) | Persist each ring atlas locally in IndexedDB between visits | page |
| `app-sector-link-landing` | **on** | [On](https://arcward.app/?flags=app-sector-link-landing) · [Off](https://arcward.app/?flags=no-app-sector-link-landing) | Land sector links and bare ring links 50-300 m in front of the sector best notable feature, facing it | page |
| `arch-earthshine` | off | [On](https://arcward.app/?flags=arch-earthshine) · [Off](https://arcward.app/?flags=no-arch-earthshine) | Ring-Arch Opposite-Wall Nocturnal Archlight Sky Bounce (render pass) | render |
| `arch-lens` | off | [On](https://arcward.app/?flags=arch-lens) · [Off](https://arcward.app/?flags=no-arch-lens) | Survey Reticle Inspector & Geometric Triangulation of Arch Ridges, Antipode Arcs & Rim Walls (Alt+Shift+X) | page |
| `arch-optics` | **on** | [On](https://arcward.app/?flags=arch-optics) · [Off](https://arcward.app/?flags=no-arch-optics) | Additive overhead Ringworld Arch atmospheric & optical realism (render pass) | render |
| `arch-sightlines` | off | [On](https://arcward.app/?flags=arch-sightlines) · [Off](https://arcward.app/?flags=no-arch-sightlines) | Overhead ring-arch landmark callouts, gaze readout, and shadow-square sightlines (O) | page |
| `arch-sunbeams` | off | [On](https://arcward.app/?flags=arch-sunbeams) · [Off](https://arcward.app/?flags=no-arch-sunbeams) | Volumetric crepuscular sunbeams & terminator light shafts along the Ringworld star vector (Alt+Shift+B) | page + render |
| `arch-telescope` | off | [On](https://arcward.app/?flags=arch-telescope) · [Off](https://arcward.app/?flags=no-arch-telescope) | Arch telescope: press . to raise it, zoom on the arch with the wheel or a pinch, read the place, pin it as a waypoint (travel needs quick-jump) | page + render |
| `atmo-hifi` | **on** | [On](https://arcward.app/?flags=atmo-hifi) · [Off](https://arcward.app/?flags=no-atmo-hifi) | Hillaire multi-scattering atmosphere, froxel haze, light shafts, and sky light (replaces M1 sky and atmosphere) | page + render |
| `audio-ambience` | **on** | [On](https://arcward.app/?flags=audio-ambience) · [Off](https://arcward.app/?flags=no-audio-ambience) | Procedural AudioWorklet wind, thin-air attenuation, submersion muffling, and shoreline water ambience | page |
| `audio-compass` | off | [On](https://arcward.app/?flags=audio-compass) · [Off](https://arcward.app/?flags=no-audio-compass) | Spatial Audio Compass cardinal ear-cons, stereo landmark ping bell & airborne glide variometer (Alt+Shift+8) | page |
| `audio-director` | **on** | [On](https://arcward.app/?flags=audio-director) · [Off](https://arcward.app/?flags=no-audio-director) | Unified shared-context AudioDirector, ring-seeded generative ambient music blooms & WCAG AcousticCueBus captions (Alt+Shift+D mute) | page |
| `audio-soundscape` | **on** | [On](https://arcward.app/?flags=audio-soundscape) · [Off](https://arcward.app/?flags=no-audio-soundscape) | Procedural AudioWorklet rim shear, upper-slab air, cave & canyon acoustics, spatial water/waterfalls, living canopy/chorus, craft slipstream, shadow-edge stillness, and directional captions | page |
| `audio-stings` | **on** | [On](https://arcward.app/?flags=audio-stings) · [Off](https://arcward.app/?flags=no-audio-stings) | Ring-seeded procedural earned-moment stings (discovery, dawn after night, first high-ground arch view) with zero idle background CPU | page |
| `axial-beams` | off | [On](https://arcward.app/?flags=axial-beams) · [Off](https://arcward.app/?flags=no-axial-beams) | O'Neill Cylinder Window-Strip Mirror Sunbeams & Axial Light Curtains (render pass) | render |
| `banner-clouds` | off | [On](https://arcward.app/?flags=banner-clouds) · [Off](https://arcward.app/?flags=no-banner-clouds) | Summit Lee-Side Orographic Banner Cloud Plumes (render pass) | render |
| `biome-scanner` | off | [On](https://arcward.app/?flags=biome-scanner) · [Off](https://arcward.app/?flags=no-biome-scanner) | Live terrain, climate, biome, and local native species field instrument (Shift+J) | page |
| `blossom-drift` | off | [On](https://arcward.app/?flags=blossom-drift) · [Off](https://arcward.app/?flags=no-blossom-drift) | Wind-swept forest blossom petals & golden leaf drift (render pass) | render |
| `boost-overdrive` | off | [On](https://arcward.app/?flags=boost-overdrive) · [Off](https://arcward.app/?flags=no-boost-overdrive) | Flight boost overdrive capacitor, Mach telemetry, Q/E barrel-roll evade, R Split-S reversal & overdrive HUD | page |
| `boost-router` | off | [On](https://arcward.app/?flags=boost-router) · [Off](https://arcward.app/?flags=no-boost-router) | Pulse-Boost Ship & Arcward Flycycle Power/Boost Pip Router HUD (Alt+Shift+J) | page |
| `brash-ice` | off | [On](https://arcward.app/?flags=brash-ice) · [Off](https://arcward.app/?flags=no-brash-ice) | Proglacial lagoon & fjord floating brash-ice & ice-pancake floes (render pass) | render |
| `builders-gate` | off | [On](https://arcward.app/?flags=builders-gate) · [Off](https://arcward.app/?flags=no-builders-gate) | M6 Builders' Inter-Ring Jump Gate & gravitational-lensed wormhole portal overhead | page + render |
| `building` | **on** | [On](https://arcward.app/?flags=building) · [Off](https://arcward.app/?flags=no-building) | Modular snap-grid shelter construction, enclosed shelter detection, and live GPU BuildingPass sync (Shift+B) | page + render |
| `caldera-glow` | off | [On](https://arcward.app/?flags=caldera-glow) · [Off](https://arcward.app/?flags=no-caldera-glow) | Volcanic Caldera Magma-Fissure & Vent Glow (render pass) | render |
| `canopy-mist` | off | [On](https://arcward.app/?flags=canopy-mist) · [Off](https://arcward.app/?flags=no-canopy-mist) | Rising morning forest-canopy transpiration mist & sunlit woodland vapor wisps (render pass) | render |
| `canopy-spores` | off | [On](https://arcward.app/?flags=canopy-spores) · [Off](https://arcward.app/?flags=no-canopy-spores) | Sunlit Woodland Golden Pollen & Dusk Forest Spores (render pass) | render |
| `canyon-shimmer` | off | [On](https://arcward.app/?flags=canyon-shimmer) · [Off](https://arcward.app/?flags=no-canyon-shimmer) | Sunlit Badlands & Desert Red-Rock Thermal Heat-Haze Shimmer (render pass) | render |
| `canyon-swifts` | off | [On](https://arcward.app/?flags=canyon-swifts) · [Off](https://arcward.app/?flags=no-canyon-swifts) | Wheeling cliff, karst-spire & canyon swift flocks (render pass) | render |
| `caves-lighting` | **on** | [On](https://arcward.app/?flags=caves-lighting) · [Off](https://arcward.app/?flags=no-caves-lighting) | Skylight/starwell shafts, subterranean SDF enclosure lighting, and suit headlamp (Shift+C) inside caves | page + render |
| `chord-arc` | off | [On](https://arcward.app/?flags=chord-arc) · [Off](https://arcward.app/?flags=no-chord-arc) | 3D luminous ballistic chord-drive trajectory ribbon, apex beacon & landing target ring (Alt+Shift+C) | page + render |
| `chord-drive` | off | [On](https://arcward.app/?flags=chord-drive) · [Off](https://arcward.app/?flags=no-chord-drive) | Tier 4 Sub-Orbital Pulse / Ballistic Chord Drive above the air slab (KeyG lock, KeyH launch/abort) | page |
| `circumzenithal-arc` | off | [On](https://arcward.app/?flags=circumzenithal-arc) · [Off](https://arcward.app/?flags=no-circumzenithal-arc) | High-Altitude Prismatic Circumzenithal Overhead Ice-Crystal Arc (render pass) | render |
| `cirrus-wisps` | off | [On](https://arcward.app/?flags=cirrus-wisps) · [Off](https://arcward.app/?flags=no-cirrus-wisps) | High-Altitude Cirrus Mare's-Tail Ice-Crystal Wisps (render pass) | render |
| `class-atmosphere` | **on** | [On](https://arcward.app/?flags=class-atmosphere) · [Off](https://arcward.app/?flags=no-class-atmosphere) | Per-class stellar colour temperature and atmospheric scattering profiles (D1 identity) | page |
| `cliff-spray` | off | [On](https://arcward.app/?flags=cliff-spray) · [Off](https://arcward.app/?flags=no-cliff-spray) | Wind-whipped coastal sea-cliff spray & surf spindrift plumes (render pass) | render |
| `cloud-glories` | off | [On](https://arcward.app/?flags=cloud-glories) · [Off](https://arcward.app/?flags=no-cloud-glories) | M3 high-altitude Pilot's Glory & anti-solar cloud-top fogbow | page + render |
| `cloud-glory` | off | [On](https://arcward.app/?flags=cloud-glory) · [Off](https://arcward.app/?flags=no-cloud-glory) | Aviation anti-solar cloud glory & concentric Mie diffraction corona (render pass) | render |
| `cloud-lightning` | off | [On](https://arcward.app/?flags=cloud-lightning) · [Off](https://arcward.app/?flags=no-cloud-lightning) | Distant Thunderhead Intra-Cloud Sheet Glow & Soft Anvil Illumination (render pass) | render |
| `cloud-virga` | off | [On](https://arcward.app/?flags=cloud-virga) · [Off](https://arcward.app/?flags=no-cloud-virga) | Distant rain-curtain virga & sunlit cloudburst squall shafts (render pass) | render |
| `coastal-surf` | off | [On](https://arcward.app/?flags=coastal-surf) · [Off](https://arcward.app/?flags=no-coastal-surf) | Procedural Shoreline Breaking Surf & Sunlit Sea-Spray Mist (render pass) | render |
| `compat-request` | **on** | [On](https://arcward.app/?flags=compat-request) · [Off](https://arcward.app/?flags=no-compat-request) | A check, only after full WebGPU has failed, of whether this machine could run the simpler compatibility kind of WebGPU; the answer is recorded and the help panel says so | page |
| `contextual-hud` | **on** | [On](https://arcward.app/?flags=contextual-hud) · [Off](https://arcward.app/?flags=no-contextual-hud) | Contextual auto-show HUD declutter hiding dormant telemetry panels until relevant (Alt+Shift+K peek all) | page |
| `controls-guide` | **on** | [On](https://arcward.app/?flags=controls-guide) · [Off](https://arcward.app/?flags=no-controls-guide) | Adaptive Quick-Reference Controls Guide (? / Shift+/) reacting to Keyboard, Touch, Gamepad, and A11y presets | page |
| `copy-snapshots` | off | [On](https://arcward.app/?flags=copy-snapshots) · [Off](https://arcward.app/?flags=no-copy-snapshots) | Snapshots copied over message ports instead of shared memory | page |
| `coriolis-hops` | off | [On](https://arcward.app/?flags=coriolis-hops) · [Off](https://arcward.app/?flags=no-coriolis-hops) | Coriolis hop physics preview & rotating-frame effective-gravity gauge (Alt+Shift+\ toggle, Alt+Shift+- hop preview) | page |
| `craft` | **on** | [On](https://arcward.app/?flags=craft) · [Off](https://arcward.app/?flags=no-craft) | Personal craft tiers (Suit boost, Flycycle, Personal ship) and rotating-frame HUD | page + render |
| `craft-boost-gates` | off | [On](https://arcward.app/?flags=craft-boost-gates) · [Off](https://arcward.app/?flags=no-craft-boost-gates) | Procedural airborne Flycycle & Ship valley boost-ring courses with live splits and CraftBoostGatesPass rendering | page + render |
| `craft-ghost` | off | [On](https://arcward.app/?flags=craft-ghost) · [Off](https://arcward.app/?flags=no-craft-ghost) | Personal-Best & Ring-Champion ghost telemetry replay with live split-delta HUD and holographic wake beacon (Shift+R) | page + render |
| `craft-slipstream` | off | [On](https://arcward.app/?flags=craft-slipstream) · [Off](https://arcward.app/?flags=no-craft-slipstream) | Wingtip slipstream ribbons & pulse-boost Mach shock rings for Flycycle & Personal Ship (Alt+Shift+S) | page + render |
| `craft-sonic-cone` | off | [On](https://arcward.app/?flags=craft-sonic-cone) · [Off](https://arcward.app/?flags=no-craft-sonic-cone) | Procedural 3D Mach vapor condensation cones & glowing afterburner shock diamonds on boosting craft | page + render |
| `crash-replay` | **on** | [On](https://arcward.app/?flags=crash-replay) · [Off](https://arcward.app/?flags=no-crash-replay) | Deterministic 30-second quantized input-ring crash replay capture (dev/preview attachment + Shift+Alt+R local copy) | page |
| `cylinder-cityglow` | off | [On](https://arcward.app/?flags=cylinder-cityglow) · [Off](https://arcward.app/?flags=no-cylinder-cityglow) | O'Neill Interior Nocturnal Opposite-Strip City Glow & Axial-Hub Beacons (render pass) | render |
| `cylinder-light-sources` | off | [On](https://arcward.app/?flags=cylinder-light-sources) · [Off](https://arcward.app/?flags=no-cylinder-light-sources) | Closed cylinders lit by their own sources: sunlight through mirrored window strips, or an axial lamp | page |
| `debug-grid` | off | [On](https://arcward.app/?flags=debug-grid) · [Off](https://arcward.app/?flags=no-debug-grid) | Test pattern (render pass) | render |
| `diamond-dust` | off | [On](https://arcward.app/?flags=diamond-dust) · [Off](https://arcward.app/?flags=no-diamond-dust) | Sunlit Frigid-Air Alpine Diamond-Dust Ice Crystal Sparkle (render pass) | render |
| `digging` | off | [On](https://arcward.app/?flags=digging) · [Off](https://arcward.app/?flags=no-digging) | Live M2 interactive terrain digging, OPFS edit-log persistence, and DiggingPass mesh sync (Q carve/apply, Shift+Q HUD) | page + render |
| `dune-saltation` | off | [On](https://arcward.app/?flags=dune-saltation) · [Off](https://arcward.app/?flags=no-dune-saltation) | Wind-Blown Golden Desert Dune-Crest Sand Saltation & Ridge Streamers (render pass) | render |
| `echo-stones` | **on** | [On](https://arcward.app/?flags=echo-stones) · [Off](https://arcward.app/?flags=no-echo-stones) | Procedural Resonance Echo-Stones with 3D WebGPU monoliths, harmonic motifs, Tier 1 captions, press-to-play default, and OPFS persistence (KeyN) | page + render |
| `eclipse-corona` | off | [On](https://arcward.app/?flags=eclipse-corona) · [Off](https://arcward.app/?flags=no-eclipse-corona) | Ringworld Shadow-Square Eclipse Diamond-Ring & Chromospheric Rim (render pass) | render |
| `eclipse-watch` | off | [On](https://arcward.app/?flags=eclipse-watch) · [Off](https://arcward.app/?flags=no-eclipse-watch) | Shadow-plate eclipse & solar-day live predictor HUD with SVG ring-orbit diagram (Shift+E) | page |
| `ecology` | **on** | [On](https://arcward.app/?flags=ecology) · [Off](https://arcward.app/?flags=no-ecology) | Whole-ring seasonal ecology simulation, GPU pollen/spore field pass, and Field Readout HUD (Shift+E) | page + render |
| `endcap-veil` | off | [On](https://arcward.app/?flags=endcap-veil) · [Off](https://arcward.app/?flags=no-endcap-veil) | O'Neill Cylinder Long-Axis End-Cap Atmospheric Depth Veil & Axial-Hub Sunlight Halo (render pass) | render |
| `expedition-journal` | off | [On](https://arcward.app/?flags=expedition-journal) · [Off](https://arcward.app/?flags=no-expedition-journal) | Live Explorer Odometer, per-ring Journey Milestones persisted in localStorage & 1-click Markdown Travelogue export (Alt+Shift+1) | page |
| `expedition-loop` | off | [On](https://arcward.app/?flags=expedition-loop) · [Off](https://arcward.app/?flags=no-expedition-loop) | Unified Survey -> Lore -> Discoveries -> Traversal progression HUD (Glider, Suit, Flycycle, Ship + Sandbox toggle) | page |
| `explorer-avatars` | off | [On](https://arcward.app/?flags=explorer-avatars) · [Off](https://arcward.app/?flags=no-explorer-avatars) | 3D instanced remote explorer & badged AI-Agent avatars with hideAgents filter (Alt+Shift+V) | page + render |
| `fast-travel` | off | [On](https://arcward.app/?flags=fast-travel) · [Off](https://arcward.app/?flags=no-fast-travel) | Scenic Waypoint Warp & Express Transit: nearby coastline/peak/valley/spinward/O’Neill zero-g & opposite-strip swoop-warps plus personal bookmarks (Alt+Shift+2) | page |
| `fauna` | **on** | [On](https://arcward.app/?flags=fauna) · [Off](https://arcward.app/?flags=no-fauna) | Procedural ring-native fauna steering (< 400 m), instanced wildlife rendering, and spatial calls | page + render |
| `field-guide` | off | [On](https://arcward.app/?flags=field-guide) · [Off](https://arcward.app/?flags=no-field-guide) | Live naturalist & astrophysics field guide with contextual world phenomena and auto-discovery checklist (Alt+Shift+3) | page |
| `field-journal` | off | [On](https://arcward.app/?flags=field-journal) · [Off](https://arcward.app/?flags=no-field-journal) | Private Expedition Field Journal & Ring-Scale Photo-Survey Logbook with OPFS/IDB storage (KeyJ) | page |
| `field-notes` | off | [On](https://arcward.app/?flags=field-notes) · [Off](https://arcward.app/?flags=no-field-notes) | Photo mode (Shift+P) gains a field note: two or three true sentences about what the photo shows, saved with the photo, copyable, and on a postcard if you want it | page |
| `first-lap` | **on** | [On](https://arcward.app/?flags=first-lap) · [Off](https://arcward.app/?flags=no-first-lap) | First lap: start a lap from a cairn, a progress ring HUD, and a chime, journal entry and postcard offer on completing the ring | page |
| `first-light` | **on** | [On](https://arcward.app/?flags=first-light) · [Off](https://arcward.app/?flags=no-first-light) | Reactive first-30s arrival: dawn/eclipse timing, scenic arch vista framing, and auto-completing exploration prompt | page |
| `flag-hub` | **on** | [On](https://arcward.app/?flags=flag-hub) · [Off](https://arcward.app/?flags=no-flag-hub) | Flags panel (Flags button or Shift+F): every flag with its real on/off state, switch any one, bundles, and a short link to share | page |
| `flight-autopilot` | off | [On](https://arcward.app/?flags=flight-autopilot) · [Off](https://arcward.app/?flags=no-flight-autopilot) | Live Terrain-Following Cruise, Orbit Loiter & O’Neill Corridor Autopilot controls with instant manual override (Alt+Shift+=) | page |
| `flight-deck` | off | [On](https://arcward.app/?flags=flight-deck) · [Off](https://arcward.app/?flags=no-flight-deck) | Interactive Flight & Boost Cockpit Telemetry Deck (Alt+Shift+F) | page |
| `flight-stick` | off | [On](https://arcward.app/?flags=flight-stick) · [Off](https://arcward.app/?flags=no-flight-stick) | Fly the Flycycle and Ship with a flight stick and throttle; live axes, axis chooser and invert toggles in the controls guide (?) | page |
| `flight-trials` | off | [On](https://arcward.app/?flags=flight-trials) · [Off](https://arcward.app/?flags=no-flight-trials) | Flycycle & Ship time-trial courses with split gates, medals & PBs via Alt+Shift+T | page |
| `fly` | off | [On](https://arcward.app/?flags=fly) · [Off](https://arcward.app/?flags=no-fly) | Start in fly mode instead of walking | page + sim |
| `flythrough-tours` | off | [On](https://arcward.app/?flags=flythrough-tours) · [Off](https://arcward.app/?flags=no-flythrough-tours) | Curated multi-waypoint sightseeing tour loops across Great, Small, Bishop & O'Neill landmarks (Shift+Z) | page |
| `fog-bow` | off | [On](https://arcward.app/?flags=fog-bow) · [Off](https://arcward.app/?flags=no-fog-bow) | High-Altitude Pearlescent Cloudbow / White Fogbow (render pass) | render |
| `follow-migration` | off | [On](https://arcward.app/?flags=follow-migration) · [Off](https://arcward.app/?flags=no-follow-migration) | Follow the migration: join a herd for a ring year, see each stage and its window in local time, a herd marker and next-stage waypoint, journal pages for stages you were there for, and a last page | page |
| `four-tier-quality` | **on** | [On](https://arcward.app/?flags=four-tier-quality) · [Off](https://arcward.app/?flags=no-four-tier-quality) | Smart integrated-GPU default (`medium` on Apple Silicon / laptops) and automatic `ultra -> high -> medium -> low` downshift on sustained GPU contention | page |
| `galactic-band` | off | [On](https://arcward.app/?flags=galactic-band) · [Off](https://arcward.app/?flags=no-galactic-band) | Galactic Dust-Lane, Nebula Wisps & Deep-Space Starfield (render pass) | render |
| `galactic-rift` | off | [On](https://arcward.app/?flags=galactic-rift) · [Off](https://arcward.app/?flags=no-galactic-rift) | Nocturnal Galactic Plane Star-Cloud Band & Dark Interstellar Dust Rift (render pass) | render |
| `gamepad-haptics` | **on** | [On](https://arcward.app/?flags=gamepad-haptics) · [Off](https://arcward.app/?flags=no-gamepad-haptics) | Subtle Gamepad dual-rumble feedback for craft boost, touchdown, thermal updrafts & digging | page |
| `gear` | off | [On](https://arcward.app/?flags=gear) · [Off](https://arcward.app/?flags=no-gear) | Survey lenses (Shift+V), pressurized rim suits, shelter beacons & relay repairs (Wave M5-C gear HUD) | page + render |
| `gegenschein` | off | [On](https://arcward.app/?flags=gegenschein) · [Off](https://arcward.app/?flags=no-gegenschein) | Nocturnal Deep-Sky Gegenschein Antisolar Counterglow (render pass) | render |
| `geothermal-plumes` | off | [On](https://arcward.app/?flags=geothermal-plumes) · [Off](https://arcward.app/?flags=no-geothermal-plumes) | Volcanic fumarole steam plumes & geothermal hot-spring vents (render pass) | render |
| `glacier-calving` | off | [On](https://arcward.app/?flags=glacier-calving) · [Off](https://arcward.app/?flags=no-glacier-calving) | Tidewater glacier ice-cliff calving mist & brash-ice plumes (render pass) | render |
| `glass-hud` | off | [On](https://arcward.app/?flags=glass-hud) · [Off](https://arcward.app/?flags=no-glass-hud) | Shader-composited HTML-in-Canvas frosted-glass HUD with live HDR world-light refraction and WCAG AA adaptive scrim (auto-falls back to plain DOM when unsupported) | page + render |
| `gorge-spraybows` | off | [On](https://arcward.app/?flags=gorge-spraybows) · [Off](https://arcward.app/?flags=no-gorge-spraybows) | Sunlit gorge & cascade mist spray-bows (render pass) | render |
| `green-flash` | off | [On](https://arcward.app/?flags=green-flash) · [Off](https://arcward.app/?flags=no-green-flash) | Sunset & Sunrise Atmospheric Dispersion Emerald Green Flash (render pass) | render |
| `habitat-lights` | **on** | [On](https://arcward.app/?flags=habitat-lights) · [Off](https://arcward.app/?flags=no-habitat-lights) | Dusk and night horizon settlement clusters, harbor lights, and ridgeway lanterns (zero draws in daylight) | page + render |
| `habitat-telemetry` | off | [On](https://arcward.app/?flags=habitat-telemetry) · [Off](https://arcward.app/?flags=no-habitat-telemetry) | Live O'Neill Cylinder gravity/microgravity/end-cap/strip & Ringworld AGL/speed/Level-5 region telemetry pill (Alt+Shift+Y) | page |
| `halo-sundogs` | off | [On](https://arcward.app/?flags=halo-sundogs) · [Off](https://arcward.app/?flags=no-halo-sundogs) | 22-degree solar ice halo, twin prismatic parhelia (render pass) | render |
| `hdr-sky` | off | [On](https://arcward.app/?flags=hdr-sky) · [Off](https://arcward.app/?flags=no-hdr-sky) | HDR sky on HDR screens: brighter star, arch and glitter; Auto/Off and strength in Options | page |
| `hdr-test-pattern` | off | [On](https://arcward.app/?flags=hdr-test-pattern) · [Off](https://arcward.app/?flags=no-hdr-test-pattern) | Debug: full-screen HDR test pattern with an Extended/Standard switch | page |
| `hero-landmarks` | **on** | [On](https://arcward.app/?flags=hero-landmarks) · [Off](https://arcward.app/?flags=no-hero-landmarks) | Monumental Builder monoliths, transit portals, and twilight trailhead spires grounded along terrain ridges and overlooks | page + render |
| `horizon-cues` | **on** | [On](https://arcward.app/?flags=horizon-cues) · [Off](https://arcward.app/?flags=no-horizon-cues) | Diegetic atmospheric Horizon Pull cues and passive Signature World Experience discoveries into Field Guide | page + render |
| `hull-walk` | off | [On](https://arcward.app/?flags=hull-walk) · [Off](https://arcward.app/?flags=no-hull-walk) | The hull walk: cycle out through an undercroft hatch, walk the underside on magnetic boots, and be reeled back by the tether (comfort grid and horizon respected) | page + render |
| `hydro-skimmer` | off | [On](https://arcward.app/?flags=hydro-skimmer) · [Off](https://arcward.app/?flags=no-hydro-skimmer) | River hydro-skimmer hydrofoil lift physics, rim-cascade glider handoff preview & foil audio cues (Alt+Shift+Home toggle, Alt+Shift+/ skim preview) | page |
| `ice-halo` | off | [On](https://arcward.app/?flags=ice-halo) · [Off](https://arcward.app/?flags=no-ice-halo) | Physical 22-degree atmospheric ice-crystal halo & twin sundogs (render pass) | render |
| `iceberg-drift` | off | [On](https://arcward.app/?flags=iceberg-drift) · [Off](https://arcward.app/?flags=no-iceberg-drift) | Floating tabular icebergs, sea-ice floes & turquoise underwater ice shelves (render pass) | render |
| `input-touch-and-drag-look` | **on** | [On](https://arcward.app/?flags=input-touch-and-drag-look) · [Off](https://arcward.app/?flags=no-input-touch-and-drag-look) | Touch controls (left thumb moves, right thumb looks, buttons), mouse drag-to-look, keyboard look | page |
| `instant-class-switch` | **on** | [On](https://arcward.app/?flags=instant-class-switch) · [Off](https://arcward.app/?flags=no-instant-class-switch) | Hot-swap ring classes in place via 1-9 or Keep view preserving elevation, look, and time | page |
| `interaction-v2` | off | [On](https://arcward.app/?flags=interaction-v2) · [Off](https://arcward.app/?flags=no-interaction-v2) | Drag-first trackpad look (no single-click lock), double-tap Space fly, V auto-walk cruise, and subtle aim reticle | page |
| `internal-pixel-cap` | **on** | [On](https://arcward.app/?flags=internal-pixel-cap) · [Off](https://arcward.app/?flags=no-internal-pixel-cap) | Cap the renderer’s internal pixels per frame on big screens | page |
| `kelp-forest` | off | [On](https://arcward.app/?flags=kelp-forest) · [Off](https://arcward.app/?flags=no-kelp-forest) | Shallow-coast swaying giant kelp fronds & underwater canopy (render pass) | render |
| `keyboard-lock` | **on** | [On](https://arcward.app/?flags=keyboard-lock) · [Off](https://arcward.app/?flags=no-keyboard-lock) | Locks Escape in Fullscreen + Pointer Lock so quick Esc taps open Options without exiting Fullscreen | page |
| `keyboard-look` | off | [On](https://arcward.app/?flags=keyboard-look) · [Off](https://arcward.app/?flags=no-keyboard-look) | Look with the arrow keys while W A S D move | page |
| `lagoon-shafts` | off | [On](https://arcward.app/?flags=lagoon-shafts) · [Off](https://arcward.app/?flags=no-lagoon-shafts) | Sunlit coral-atoll & lagoon underwater light shafts (render pass) | render |
| `landing-beacons` | off | [On](https://arcward.app/?flags=landing-beacons) · [Off](https://arcward.app/?flags=no-landing-beacons) | Terrain flatness landing-zone beacons, approach glide-slope HUD, and sky-visible pad pillars (Shift+D) | page + render |
| `langmuir-foam` | off | [On](https://arcward.app/?flags=langmuir-foam) · [Off](https://arcward.app/?flags=no-langmuir-foam) | Open-ocean wind-aligned Langmuir foam lanes & cresting whitecaps (render pass) | render |
| `lenticular-caps` | off | [On](https://arcward.app/?flags=lenticular-caps) · [Off](https://arcward.app/?flags=no-lenticular-caps) | Layered Orographic Mountain-Peak Lenticular Cap Clouds (render pass) | render |
| `lighter-graphics-offer` | **on** | [On](https://arcward.app/?flags=lighter-graphics-offer) · [Off](https://arcward.app/?flags=no-lighter-graphics-offer) | A card that offers lighter graphics when the frame rate stays low on high quality, and later visits that remember the answer | page |
| `live-presence` | **on** | [On](https://arcward.app/?flags=live-presence) · [Off](https://arcward.app/?flags=no-live-presence) | Phase-2 live presence (/w/<ring>) via RingPresenceDO + Level-5 RegionShardDO 44 B binary poses, visible by default (hide with one click) & AI Explorer toggle (Alt+Shift+P) | page |
| `living-explore` | off | [On](https://arcward.app/?flags=living-explore) · [Off](https://arcward.app/?flags=no-living-explore) | Curated Living Explore game bundle (landmarks, Atlas, Survey, Audio, Photo Mode, A11y, Flag Hub, brisk traversal & Explore Modes drawer) | page |
| `lore-decoder` | **on** | [On](https://arcward.app/?flags=lore-decoder) · [Off](https://arcward.app/?flags=no-lore-decoder) | Builders' script decoder panel, ring history, and site inscription study (Shift+L) | page + render |
| `lore-expedition` | off | [On](https://arcward.app/?flags=lore-expedition) · [Off](https://arcward.app/?flags=no-lore-expedition) | Three-site Builder expeditions: a witness, a record and a consequence of a real incident, found in any order (needs the lore decoder) | page |
| `lunar-moonbow` | off | [On](https://arcward.app/?flags=lunar-moonbow) · [Off](https://arcward.app/?flags=no-lunar-moonbow) | Archlight & Nocturnal Moonbow (render pass) | render |
| `magic-window` | off | [On](https://arcward.app/?flags=magic-window) · [Off](https://arcward.app/?flags=no-magic-window) | Magic window: on a phone, a "Look around" button makes the view follow the phone (a link with ?look=window shows it prominently) | page |
| `mcp-connect` | off | [On](https://arcward.app/?flags=mcp-connect) · [Off](https://arcward.app/?flags=no-mcp-connect) | Invite an AI Agent modal (Alt+Shift+N) with copyable MCP config, Explorer prompt, WebMCP status & guardrails | page |
| `meadow-butterflies` | off | [On](https://arcward.app/?flags=meadow-butterflies) · [Off](https://arcward.app/?flags=no-meadow-butterflies) | Daytime lowland meadow & cloud-forest fluttering butterfly swarms (render pass) | render |
| `meadow-fireflies` | off | [On](https://arcward.app/?flags=meadow-fireflies) · [Off](https://arcward.app/?flags=no-meadow-fireflies) | Twilight meadow fireflies & daytime sunlit butterflies/pollen (render pass) | render |
| `meteor-shower` | off | [On](https://arcward.app/?flags=meteor-shower) · [Off](https://arcward.app/?flags=no-meteor-shower) | Upper-atmosphere meteoroid entry streaks & plasma trails in dusk/umbra sky (Alt+Shift+M) | page + render |
| `micro-life` | **on** | [On](https://arcward.app/?flags=micro-life) · [Off](https://arcward.app/?flags=no-micro-life) | GPU-driven instanced sunlit pollen, twilight bioluminescent fireflies, and wind-carried debris | page + render |
| `midi-instruments` | off | [On](https://arcward.app/?flags=midi-instruments) · [Off](https://arcward.app/?flags=no-midi-instruments) | Play echo stone tones from a MIDI keyboard in the ring's scale: "Connect a keyboard" in the echo stones bar (asks for MIDI only when pressed) | page |
| `migration-flocks` | off | [On](https://arcward.app/?flags=migration-flocks) · [Off](https://arcward.app/?flags=no-migration-flocks) | M3 seasonal sky-migration V-formations & high-altitude thermal flocks | page + render |
| `mobile-quality-tier` | **on** | [On](https://arcward.app/?flags=mobile-quality-tier) · [Off](https://arcward.app/?flags=no-mobile-quality-tier) | Phones (or any device with the flag in the link) start at low quality, the canvas resolution adapts to the frame rate, and a missing WebGPU gets a full-screen message | page |
| `mobile-shell` | **on** | [On](https://arcward.app/?flags=mobile-shell) · [Off](https://arcward.app/?flags=no-mobile-shell) | Phone mode: full screen, landscape lock, wake lock, no scroll or zoom (on by default on touch devices) | page |
| `models` | **on** | [On](https://arcward.app/?flags=models) · [Off](https://arcward.app/?flags=no-models) | Instanced 3D ruins, stations, props, and craft models (when combined with craft) | page + render |
| `nacreous-clouds` | off | [On](https://arcward.app/?flags=nacreous-clouds) · [Off](https://arcward.app/?flags=no-nacreous-clouds) | Iridescent Stratospheric Mother-of-Pearl Wave Clouds (render pass) | render |
| `next-overlook` | off | [On](https://arcward.app/?flags=next-overlook) · [Off](https://arcward.app/?flags=no-next-overlook) | Cycle between spatially separated scenic overlooks via G or floating button | page |
| `noctilucent` | off | [On](https://arcward.app/?flags=noctilucent) · [Off](https://arcward.app/?flags=no-noctilucent) | Electric-blue twilight noctilucent mesospheric clouds (render pass) | render |
| `noctilucent-clouds` | off | [On](https://arcward.app/?flags=noctilucent-clouds) · [Off](https://arcward.app/?flags=no-noctilucent-clouds) | Deep-twilight electric-blue mesospheric noctilucent wave clouds (render pass) | render |
| `offline-cache` | off | [On](https://arcward.app/?flags=offline-cache) · [Off](https://arcward.app/?flags=no-offline-cache) | Bounded 32 MiB static-asset pre-warm cache (arcward-assets-v1) & tab-discard spot resume toast (Alt+Shift+Q) | page |
| `oneill-cylinder` | off | [On](https://arcward.app/?flags=oneill-cylinder) · [Off](https://arcward.app/?flags=no-oneill-cylinder) | O’Neill cylinder Option A closed end-cap renderer & preset switcher (Closed Cylinder, Deep Cylinder) | page |
| `oneill-mirror-glint` | off | [On](https://arcward.app/?flags=oneill-mirror-glint) · [Off](https://arcward.app/?flags=no-oneill-mirror-glint) | O'Neill Cylinder 45° External Solar Mirror Specular Sky-Glint & Window-Mullion Light Bands (render pass) | render |
| `options-drawer` | off | [On](https://arcward.app/?flags=options-drawer) · [Off](https://arcward.app/?flags=no-options-drawer) | Unified Options & Settings drawer (World & Visuals, Craft & Exploration, Audio & Captions, HUD & Comfort) plus Wave 1 core defaults | page |
| `orbital-relays` | off | [On](https://arcward.app/?flags=orbital-relays) · [Off](https://arcward.app/?flags=no-orbital-relays) | M6 Orbital Relay Constellation, high-orbit traffic lanes & solar-mirror glints | page + render |
| `outpost-radio` | off | [On](https://arcward.app/?flags=outpost-radio) · [Off](https://arcward.app/?flags=no-outpost-radio) | Procedural 118.0–136.0 MHz Ring relay/beacon receiver & SVG spectrum meter (Alt+Shift+R) | page |
| `overview-plants` | off | [On](https://arcward.app/?flags=overview-plants) · [Off](https://arcward.app/?flags=no-overview-plants) | Living-world forest and biosphere colour cover on the sky arch (Tree of Life & Ecology) | page |
| `overview-skirt` | **on** | [On](https://arcward.app/?flags=overview-skirt) · [Off](https://arcward.app/?flags=no-overview-skirt) | Low-cost overview-driven curved horizon skirt (render pass) | render |
| `parhelic-circle` | off | [On](https://arcward.app/?flags=parhelic-circle) · [Off](https://arcward.app/?flags=no-parhelic-circle) | 360-degree Horizontal Ice-Crystal Parhelic Circle, ±120-degree Parhelia & 180-degree Anthelion Glow (render pass) | render |
| `perf-profiler` | off | [On](https://arcward.app/?flags=perf-profiler) · [Off](https://arcward.app/?flags=no-perf-profiler) | Live 300-frame sparkline, p50/p95/p99 & >20ms hitch profiler, GPU pass bars, and JSON snapshot copy (Alt+Shift+O) | page |
| `photo-mode` | **on** | [On](https://arcward.app/?flags=photo-mode) · [Off](https://arcward.app/?flags=no-photo-mode) | Cinematic Photo & Ring-Day Timelapse drawer, solar phase scrubber, framing guides & Postcard PNG export (Shift+P) | page |
| `photo-studio` | off | [On](https://arcward.app/?flags=photo-studio) · [Off](https://arcward.app/?flags=no-photo-studio) | Cinematic Photo Studio & Postcard Capture: Rule-of-Thirds & Golden Spiral guides, solo lighting presets, aspect letterbox framing & stamped PNG export (Alt+Shift+9) | page |
| `physical-artifacts` | off | [On](https://arcward.app/?flags=physical-artifacts) · [Off](https://arcward.app/?flags=no-physical-artifacts) | Deterministic river bottles and procedural wind chimes with OPFS persistence, 3D WebGPU pass, and spatial chime audio (KeyY) | page + render |
| `player-reports` | off | [On](https://arcward.app/?flags=player-reports) · [Off](https://arcward.app/?flags=no-player-reports) | A Report button on shared /w/ worlds: send a build, echo stone or the world name to the moderators | page |
| `postcard` | off | [On](https://arcward.app/?flags=postcard) · [Off](https://arcward.app/?flags=no-postcard) | One-click clean postcard PNG capture with optional address caption and link copy | page |
| `pressure-governor` | off | [On](https://arcward.app/?flags=pressure-governor) · [Off](https://arcward.app/?flags=no-pressure-governor) | Stepping graphics quality down on sustained serious or critical CPU pressure in automatic mode, and recovering after calm headroom | page |
| `preview-fallback` | off | [On](https://arcward.app/?flags=preview-fallback) · [Off](https://arcward.app/?flags=no-preview-fallback) | Interactive non-WebGPU Ringworld Preview & Acoustic Postcard Mode (Canvas2D panoramic arch horizon + procedural Web Audio soundscape) | page |
| `pump-basin` | off | [On](https://arcward.app/?flags=pump-basin) · [Off](https://arcward.app/?flags=no-pump-basin) | Pump basin repair prototype: repairable headworks, rising dry-channel shoreline & wading/swimming basin (#5988) | page |
| `quick-jump` | off | [On](https://arcward.app/?flags=quick-jump) · [Off](https://arcward.app/?flags=no-quick-jump) | Point-and-click quick-jump teleport to ground terrain or the overhead sky arch (T) | page |
| `reef-shoals` | off | [On](https://arcward.app/?flags=reef-shoals) · [Off](https://arcward.app/?flags=no-reef-shoals) | Coastal shallow-lagoon fish shoals & gliding manta silhouettes (render pass) | render |
| `render-ambient` | **on** | [On](https://arcward.app/?flags=render-ambient) · [Off](https://arcward.app/?flags=no-render-ambient) | Ambient occlusion (render pass) | render |
| `render-atmosphere` | **on** | [On](https://arcward.app/?flags=render-atmosphere) · [Off](https://arcward.app/?flags=no-render-atmosphere) | Aerial perspective (render pass) | render |
| `render-clouds` | **on** | [On](https://arcward.app/?flags=render-clouds) · [Off](https://arcward.app/?flags=no-render-clouds) | Volumetric clouds (render pass) | render |
| `render-ground-cover` | **on** | [On](https://arcward.app/?flags=render-ground-cover) · [Off](https://arcward.app/?flags=no-render-ground-cover) | Procedural ground cover (render pass) | render |
| `render-hifi` | **on** | [On](https://arcward.app/?flags=render-hifi) · [Off](https://arcward.app/?flags=no-render-hifi) | Full M1.5 visual stack umbrella (Hillaire atmosphere, PBR surfaces, shadows, water, reflections, trees, groundcover, clouds, ambient occlusion, micro-life, waterfalls, horizon skirt, sky delighters, TAA, and post) | page + render |
| `render-post` | **on** | [On](https://arcward.app/?flags=render-post) · [Off](https://arcward.app/?flags=no-render-post) | Post-processing (render pass) | render |
| `render-reflections` | **on** | [On](https://arcward.app/?flags=render-reflections) · [Off](https://arcward.app/?flags=no-render-reflections) | Screen-space reflections + octahedral sky-and-arch probe (render pass) | render |
| `render-shadows` | **on** | [On](https://arcward.app/?flags=render-shadows) · [Off](https://arcward.app/?flags=no-render-shadows) | Terrain self-shadowing and cascaded shadow maps for trees, props and structures (render pass) | render |
| `render-sky` | **on** | [On](https://arcward.app/?flags=render-sky) · [Off](https://arcward.app/?flags=no-render-sky) | Sky (render pass) | render |
| `render-terrain` | **on** | [On](https://arcward.app/?flags=render-terrain) · [Off](https://arcward.app/?flags=no-render-terrain) | Terrain (render pass) | render |
| `render-trees` | **on** | [On](https://arcward.app/?flags=render-trees) · [Off](https://arcward.app/?flags=no-render-trees) | Trees (render pass) | render |
| `render-water` | **on** | [On](https://arcward.app/?flags=render-water) · [Off](https://arcward.app/?flags=no-render-water) | High-fidelity water (render pass) | render |
| `render-waterfalls` | **on** | [On](https://arcward.app/?flags=render-waterfalls) · [Off](https://arcward.app/?flags=no-render-waterfalls) | High-fidelity waterfalls, rapids boost, and rim cascades (render pass) | render |
| `rim-ascender` | off | [On](https://arcward.app/?flags=rim-ascender) · [Off](https://arcward.app/?flags=no-rim-ascender) | Rim-wall barometric atmosphere, vacuum sky-track & ascender telemetry bridge (Alt+Shift+' toggle, Alt+Shift+` 3-phase preview) | page |
| `rim-aurora` | off | [On](https://arcward.app/?flags=rim-aurora) · [Off](https://arcward.app/?flags=no-rim-aurora) | High-altitude magnetospheric aurora curtains arcing above Ringworld rimwalls (Alt+Shift+A) | page + render |
| `rim-launch-plumes` | off | [On](https://arcward.app/?flags=rim-launch-plumes) · [Off](https://arcward.app/?flags=no-rim-launch-plumes) | M6 Rim-Port spinward spacecraft launch plumes & high-altitude orbital ascent contrails | page + render |
| `rim-lightning` | off | [On](https://arcward.app/?flags=rim-lightning) · [Off](https://arcward.app/?flags=no-rim-lightning) | Rimwall atmospheric sheet-lightning & calm storm swells behind WCAG 2.3.1 rate ceiling (Alt+Shift+E) | page + render |
| `rim-meteors` | off | [On](https://arcward.app/?flags=rim-meteors) · [Off](https://arcward.app/?flags=no-rim-meteors) | Upper-atmosphere grazing rim meteors & ionized twilight bolides (render pass) | render |
| `rim-scanner` | off | [On](https://arcward.app/?flags=rim-scanner) · [Off](https://arcward.app/?flags=no-rim-scanner) | Forward Topographic Cross-Section & Upward-Curvature Horizon Profiler (Alt+Shift+I) | page |
| `rim-spires` | off | [On](https://arcward.app/?flags=rim-spires) · [Off](https://arcward.app/?flags=no-rim-spires) | Great Ring 1,600 km rim-wall containment buttresses, dredged spill-mountain spires & cloud caps | page + render |
| `rim-wall-plumes` | off | [On](https://arcward.app/?flags=rim-wall-plumes) · [Off](https://arcward.app/?flags=no-rim-wall-plumes) | M4/M6 rim-wall orographic condensation plumes & end-cap vapor cascades | page + render |
| `ring-alerts` | off | [On](https://arcward.app/?flags=ring-alerts) · [Off](https://arcward.app/?flags=no-ring-alerts) | Upcoming: a list of what is about to happen at the places you watch (eclipses, first light, season turns, storms) in your local time, with a button to set a waypoint, and "Notify me" for notifications when the game is closed (needs ring-real-time) | page |
| `ring-atlas` | off | [On](https://arcward.app/?flags=ring-atlas) · [Off](https://arcward.app/?flags=no-ring-atlas) | Arcward World Atlas Featured Worlds launcher (Ringworld, O'Neill Option A/B, Deep Cylinder, Shared /w/) & personal waypoint bookmarks (Alt+Shift+Z) | page |
| `ring-codex` | off | [On](https://arcward.app/?flags=ring-codex) · [Off](https://arcward.app/?flags=no-ring-codex) | Offline encyclopedic field guide for ring classes, physical scales, and discovered landmarks (Alt+Shift+[) | page |
| `ring-minimap` | off | [On](https://arcward.app/?flags=ring-minimap) · [Off](https://arcward.app/?flags=no-ring-minimap) | Live SVG Ringworld Orbital & O'Neill Cylinder Cross-Section Mini-Map with terminator zones, Option B 3+3 strips, radial 0g altitude & rim/end-cap bar (Alt+Shift+5) | page |
| `ring-of-the-day` | off | [On](https://arcward.app/?flags=ring-of-the-day) · [Off](https://arcward.app/?flags=no-ring-of-the-day) | Today's ring card with a countdown, /day/<date> and /day/today links, and a calendar of past days with your atlas progress | page |
| `ring-real-time` | off | [On](https://arcward.app/?flags=ring-real-time) · [Off](https://arcward.app/?flags=no-ring-real-time) | Ring time: the ring keeps real time, the same for everyone and after a reload; a time in the link, the Time panel and photo mode become a marked preview with "Return to now" | page |
| `ring-repairs` | off | [On](https://arcward.app/?flags=ring-repairs) · [Off](https://arcward.app/?flags=no-ring-repairs) | Ring repairs: Faults page in the atlas (when faults exist), repair site work prompts, and sky arch illumination on completion | page |
| `ring-thermals` | off | [On](https://arcward.app/?flags=ring-thermals) · [Off](https://arcward.app/?flags=no-ring-thermals) | Ringworld thermal physics (terminator surfing, spire uplifts, rim cascades) and lift-variometer HUD (KeyL) | page |
| `ringworld-flight` | off | [On](https://arcward.app/?flags=ringworld-flight) · [Off](https://arcward.app/?flags=no-ringworld-flight) | Great Ring & Pulse-Boost Ship flight showcase (Sky Riders, sonic cone, warp streaks, rim spires, space tethers, shadow squares, starship docks & flight HUDs) | page |
| `river-dragonflies` | off | [On](https://arcward.app/?flags=river-dragonflies) · [Off](https://arcward.app/?flags=no-river-dragonflies) | Sunlit wetland & riverbank iridescent dragonfly darters (render pass) | render |
| `river-rapids` | off | [On](https://arcward.app/?flags=river-rapids) · [Off](https://arcward.app/?flags=no-river-rapids) | Sunlit whitewater river-rapids foam & braided-delta current streaks (render pass) | render |
| `salt-mirage` | off | [On](https://arcward.app/?flags=salt-mirage) · [Off](https://arcward.app/?flags=no-salt-mirage) | Sunlit salar & desert inferior heat-mirage sky-reflection pools (render pass) | render |
| `sand-devils` | off | [On](https://arcward.app/?flags=sand-devils) · [Off](https://arcward.app/?flags=no-sand-devils) | Sunbaked desert dust devils & windblown sand-crest veils (render pass) | render |
| `scale-guide` | off | [On](https://arcward.app/?flags=scale-guide) · [Off](https://arcward.app/?flags=no-scale-guide) | Interactive Scale Comparator sky overlay (Earth, 0.5 deg Moon, along-arch scale ticks) | page |
| `scenic-tour` | off | [On](https://arcward.app/?flags=scenic-tour) · [Off](https://arcward.app/?flags=no-scenic-tour) | Cinematic 5-stop guided scenic flyover for Ringworlds & O’Neill Cylinders with instant player take-over (Alt+Shift+U) | page |
| `sea-phosphor` | off | [On](https://arcward.app/?flags=sea-phosphor) · [Off](https://arcward.app/?flags=no-sea-phosphor) | Nocturnal bioluminescent shoreline & shallow-reef phosphorescence (render pass) | render |
| `sea-smoke` | off | [On](https://arcward.app/?flags=sea-smoke) · [Off](https://arcward.app/?flags=no-sea-smoke) | Arctic fjord evaporation sea-smoke steam tendrils (render pass) | render |
| `sea-traffic` | off | [On](https://arcward.app/?flags=sea-traffic) · [Off](https://arcward.app/?flags=no-sea-traffic) | Coastal sailing craft & Kelvin foam wakes (render pass) | render |
| `season-look` | **on** | [On](https://arcward.app/?flags=season-look) · [Off](https://arcward.app/?flags=no-season-look) | The land through the year: samples the season look at the camera place and sends it to the renderer so trees, grass, ground, and water change with the seasons | page |
| `seed-carrying` | off | [On](https://arcward.app/?flags=seed-carrying) · [Off](https://arcward.app/?flags=no-seed-carrying) | Seed carrying: gather seeds from a full-grown tree, plant them somewhere else, and follow how each grove is doing (saved in this browser) | page |
| `shader-debug` | off | [On](https://arcward.app/?flags=shader-debug) · [Off](https://arcward.app/?flags=no-shader-debug) | Interactive shader-debug mode pill (1-4), pixel depth/normal probe, and GPU budget strip | page + render |
| `shader-debug-depth` | off | [On](https://arcward.app/?flags=shader-debug-depth) · [Off](https://arcward.app/?flags=no-shader-debug-depth) | URL-flag entry point for `?flags=shader-debug-depth` (render pass) | render |
| `shader-debug-distance` | off | [On](https://arcward.app/?flags=shader-debug-distance) · [Off](https://arcward.app/?flags=no-shader-debug-distance) | URL-flag entry point for `?flags=shader-debug-distance` (render pass) | render |
| `shader-debug-normals` | off | [On](https://arcward.app/?flags=shader-debug-normals) · [Off](https://arcward.app/?flags=no-shader-debug-normals) | URL-flag entry point for `?flags=shader-debug-normals` (render pass) | render |
| `shadow-squares` | off | [On](https://arcward.app/?flags=shadow-squares) · [Off](https://arcward.app/?flags=no-shadow-squares) | Great Ring Orbiting Shadow-Square Eclipse Curtain, Tether Filaments & Rim Twilight Glow (render pass) | render |
| `shared-directory` | off | [On](https://arcward.app/?flags=shared-directory) · [Off](https://arcward.app/?flags=no-shared-directory) | Privacy-first active /w/ shared-worlds directory modal, AI Explorers badges & 1-click Join World (Alt+Shift+7) | page |
| `shared-edits` | off | [On](https://arcward.app/?flags=shared-edits) · [Off](https://arcward.app/?flags=no-shared-edits) | Phase-3 shared-world digging & building optimistic delta sync, server rollback & AI edit filter (Alt+Shift+X, /w/ only) | page |
| `shared-traces` | off | [On](https://arcward.app/?flags=shared-traces) · [Off](https://arcward.app/?flags=no-shared-traces) | Shared-world expedition traces: publish a few of your cairns as a route to a destination, and discover and follow traces others left (silent on /r/) | page |
| `shared-world-sync` | off | [On](https://arcward.app/?flags=shared-world-sync) · [Off](https://arcward.app/?flags=no-shared-world-sync) | Phase-1 shared-world async sync (/w/<ring>) for Cairns, Echo-Stones, World Markings, and Craft Ghosts with hideAgents toggle (silent on /r/) | page |
| `shared-worlds` | **on** | [On](https://arcward.app/?flags=shared-worlds) · [Off](https://arcward.app/?flags=no-shared-worlds) | Shared worlds bundle (/w/ only): shared-world-sync, shared-edits, explorer-avatars, and shared-directory (silent on /r/ and /; ?flags=no-shared-worlds disables all four) | page |
| `shelter-hearth` | off | [On](https://arcward.app/?flags=shelter-hearth) · [Off](https://arcward.app/?flags=no-shelter-hearth) | M5 warm shelter hearth embers, rising smoke plumes & night-shelter beacon glow | page + render |
| `shore-glow` | off | [On](https://arcward.app/?flags=shore-glow) · [Off](https://arcward.app/?flags=no-shore-glow) | Nocturnal Bioluminescent Shoreline Surf & Shallow-Lagoon Glow (render pass) | render |
| `sidekick` | off | [On](https://arcward.app/?flags=sidekick) · [Off](https://arcward.app/?flags=no-sidekick) | On-device AI sidekick drone with voice/text commands, terraforming, HUD panel, and WebMCP tools | page + render |
| `signal-cairns` | off | [On](https://arcward.app/?flags=signal-cairns) · [Off](https://arcward.app/?flags=no-signal-cairns) | Player-placed Trail Cairns and Signal Beacons with Tier 1 phrase wheel, OPFS persistence, waypoint tracking (KeyB), and live SignalCairnsPass rendering | page + render |
| `signal-fires` | off | [On](https://arcward.app/?flags=signal-fires) · [Off](https://arcward.app/?flags=no-signal-fires) | Signal fires: light a fire where you stand, feed it, and see your fires in a list and as warm points on the arch (saved in this browser) | page + render |
| `sky-arch-beacons` | off | [On](https://arcward.app/?flags=sky-arch-beacons) · [Off](https://arcward.app/?flags=no-sky-arch-beacons) | Ring-wide player presence beacons, sky-arch constellations, and opt-in privacy controls (KeyU); demo explorers until live presence ships | page |
| `sky-delighters` | **on** | [On](https://arcward.app/?flags=sky-delighters) · [Off](https://arcward.app/?flags=no-sky-delighters) | Night-sky spectacles: sister rings, seeded shooting stars, and eclipse corona | page + render |
| `sky-flocks` | off | [On](https://arcward.app/?flags=sky-flocks) · [Off](https://arcward.app/?flags=no-sky-flocks) | High-altitude soaring thermal bird flocks (render pass) | render |
| `sky-living-artefact-signals` | off | [On](https://arcward.app/?flags=sky-living-artefact-signals) · [Off](https://arcward.app/?flags=no-sky-living-artefact-signals) | Living-artefact sky macro-signals on weathered, failing, and wrecked rings (station-keeping thrusters, rim vents, arch beacons, and artificial fault arcs) | page + render |
| `sky-patrol` | off | [On](https://arcward.app/?flags=sky-patrol) · [Off](https://arcward.app/?flags=no-sky-patrol) | Soaring ring-sky flocks riding thermal updrafts, distant Ringwing sky-patrol traffic & glint telemetry (Shift+Y) | page |
| `sky-rainbow` | off | [On](https://arcward.app/?flags=sky-rainbow) · [Off](https://arcward.app/?flags=no-sky-rainbow) | Physical 42-degree primary & 51-degree secondary double rainbow with supernumerary interference fringes (render pass) | render |
| `sky-riders` | off | [On](https://arcward.app/?flags=sky-riders) · [Off](https://arcward.app/?flags=no-sky-riders) | Ring-Crested Sky-Rider flycycle patrols banking across habitable skies | page + render |
| `sky-trails` | off | [On](https://arcward.app/?flags=sky-trails) · [Off](https://arcward.app/?flags=no-sky-trails) | Orbital cargo contrails & Sky-Glider vapor arcs curving along the Arch (Alt+Shift+L) | page + render |
| `snow-squalls` | off | [On](https://arcward.app/?flags=snow-squalls) · [Off](https://arcward.app/?flags=no-snow-squalls) | Alpine & Glacial Wind-Sheared Snowfall Squall Curtains (render pass) | render |
| `soaring-hud` | off | [On](https://arcward.app/?flags=soaring-hud) · [Off](https://arcward.app/?flags=no-soaring-hud) | Sailplane Total-Energy variometer bar, thermal-core centering hint, O’Neill low-g L/D ratio & cross-country best distance (Alt+Shift+6) | page |
| `solar-corona` | off | [On](https://arcward.app/?flags=solar-corona) · [Off](https://arcward.app/?flags=no-solar-corona) | Arcward Shadow-Square Eclipse Solar Corona Helmet-Streamers & Diamond-Ring Chromosphere (render pass) | render |
| `sound-mixer` | off | [On](https://arcward.app/?flags=sound-mixer) · [Off](https://arcward.app/?flags=no-sound-mixer) | Interactive live soundscape & acoustic mixer with per-bus sliders, mono fold-down, 1-click mute & acoustic environment badge (Alt+Shift+4) | page |
| `space-tethers` | off | [On](https://arcward.app/?flags=space-tethers) · [Off](https://arcward.app/?flags=no-space-tethers) | Orbital space-elevator tether ribbons & climbing cargo light-pods anchored on highland stations | page + render |
| `spin-horizon` | off | [On](https://arcward.app/?flags=spin-horizon) · [Off](https://arcward.app/?flags=no-spin-horizon) | Flycycle & Ship Artificial Horizon + Ringworld Coriolis Bank/G-Load HUD (Alt+Shift+H) | page |
| `star-compass` | off | [On](https://arcward.app/?flags=star-compass) · [Off](https://arcward.app/?flags=no-star-compass) | Spinward / Anti-Spinward / Rimward / Solar & Arch Heading Rose HUD with SVG dial (Alt+Shift+C) | page |
| `starship-docks` | off | [On](https://arcward.app/?flags=starship-docks) · [Off](https://arcward.app/?flags=no-starship-docks) | Grounded octagonal starship landing pads with holographic approach funnels on coastal promontories and plateaus | page + render |
| `starship-hangar` | off | [On](https://arcward.app/?flags=starship-hangar) · [Off](https://arcward.app/?flags=no-starship-hangar) | Arcward Starship Hangar & Orbital Flight Deck: craft selector (Foot/Wing-Suit/Flycycle/Starship), Mach-cone & boost-overdrive telemetry, and orbital scenic jump bookmarks (Alt+Shift+;) | page |
| `starwell-beams` | off | [On](https://arcward.app/?flags=starwell-beams) · [Off](https://arcward.app/?flags=no-starwell-beams) | Volumetric azure-cyan Starwell skylight & bioluminescent vent optical beams (Alt+Shift+W) | page + render |
| `subsun-glint` | off | [On](https://arcward.app/?flags=subsun-glint) · [Off](https://arcward.app/?flags=no-subsun-glint) | High-Altitude Aviator's Subsun Specular Ice-Plate Mirror Reflection (render pass) | render |
| `subsun-glitter` | off | [On](https://arcward.app/?flags=subsun-glitter) · [Off](https://arcward.app/?flags=no-subsun-glitter) | M3 high-altitude ice-cloud subsun & plate-crystal mirror pillar | page + render |
| `summit-alpenglow` | off | [On](https://arcward.app/?flags=summit-alpenglow) · [Off](https://arcward.app/?flags=no-summit-alpenglow) | High-Peak Sunset & Sunrise Rose-Coral Alpenglow Atmospheric Halo (render pass) | render |
| `sun-glitter` | off | [On](https://arcward.app/?flags=sun-glitter) · [Off](https://arcward.app/?flags=no-sun-glitter) | High-Altitude Ocean Sun-Glitter Sparkle Road (render pass) | render |
| `sun-pillars` | off | [On](https://arcward.app/?flags=sun-pillars) · [Off](https://arcward.app/?flags=no-sun-pillars) | Ice-Crystal Vertical Sun Pillars, Circumzenithal Arc & Aviation Subsun (render pass) | render |
| `sun-shafts` | off | [On](https://arcward.app/?flags=sun-shafts) · [Off](https://arcward.app/?flags=no-sun-shafts) | Dawn/Dusk crepuscular valley sun-shafts (render pass) | render |
| `surfaces` | **on** | [On](https://arcward.app/?flags=surfaces) · [Off](https://arcward.app/?flags=no-surfaces) | PBR terrain surface materials (the hybrid surface material library in the terrain pass) (render pass) | render |
| `survival` | off | [On](https://arcward.app/?flags=survival) · [Off](https://arcward.app/?flags=no-survival) | Opt-in survival vitals, thermal/hypoxia hazards, shelter respawn, and pack HUD (Alt+Shift+B) | page + render |
| `system-space` | off | [On](https://arcward.app/?flags=system-space) · [Off](https://arcward.app/?flags=no-system-space) | Rim-wall launch ports, whole-ring reveal orbital view, and Universe Star Chart (Shift+U) | page + render |
| `taa` | **on** | [On](https://arcward.app/?flags=taa) · [Off](https://arcward.app/?flags=no-taa) | The temporal resolve (render pass) | render |
| `tangent-halo` | off | [On](https://arcward.app/?flags=tangent-halo) · [Off](https://arcward.app/?flags=no-tangent-halo) | Solar Upper Tangent Arc & Circumscribed Ice Halo (render pass) | render |
| `terminator-weather` | off | [On](https://arcward.app/?flags=terminator-weather) · [Off](https://arcward.app/?flags=no-terminator-weather) | Ringworld shadow-square terminator microclimates: dawn mist, dew glint, dusk cooling gusts, and directional captions | page + render |
| `thermal-eagles` | off | [On](https://arcward.app/?flags=thermal-eagles) · [Off](https://arcward.app/?flags=no-thermal-eagles) | Thermal-circling broad-winged raptors (render pass) | render |
| `thermal-plumes` | off | [On](https://arcward.app/?flags=thermal-plumes) · [Off](https://arcward.app/?flags=no-thermal-plumes) | Translucent rising spiral thermal updraft columns & lift wisps streamed to WebGPU (Shift+S) | page + render |
| `thermal-radar` | off | [On](https://arcward.app/?flags=thermal-radar) · [Off](https://arcward.app/?flags=no-thermal-radar) | 2D polar/chord sweep radar of nearby Builder Spires, Waterfall Mist & Rim-Cascade uplifts (Alt+Shift+.) | page |
| `topopolis-sim` | off | [On](https://arcward.app/?flags=topopolis-sim) · [Off](https://arcward.app/?flags=no-topopolis-sim) | Topopolis Systems Lab (Alt+Shift+T): 4-tab coupled hydrology, double-shell thermal, biosphere drift & governor lab for topopolis habitats | page |
| `transit` | **on** | [On](https://arcward.app/?flags=transit) · [Off](https://arcward.app/?flags=no-transit) | Under-floor tube & rim-wall transit selector (KeyZ), compressed 8-22 s journeys, and WCAG-safe shadow flicker HUD | page + render |
| `traversal-feel` | **on** | [On](https://arcward.app/?flags=traversal-feel) · [Off](https://arcward.app/?flags=no-traversal-feel) | Brisk 4 m/s walk, Shift/touch 9.5–15 m/s sprint & strider, crisp braking, 120 ms coyote/jump buffer, variable-height jump arc, curb step-up, damped 25 m/s Free-Fly & reduced-motion-safe FOV | page |
| `twilight-arch` | off | [On](https://arcward.app/?flags=twilight-arch) · [Off](https://arcward.app/?flags=no-twilight-arch) | Belt of Venus Antitwilight Arch & Zodiacal Light (render pass) | render |
| `ui-adaptive-scrim` | **on** | [On](https://arcward.app/?flags=ui-adaptive-scrim) · [Off](https://arcward.app/?flags=no-ui-adaptive-scrim) | Adaptive HUD panel scrim opacity driven by local sky and sun illumination | page |
| `ui-atlas-and-waypoints` | off | [On](https://arcward.app/?flags=ui-atlas-and-waypoints) · [Off](https://arcward.app/?flags=no-ui-atlas-and-waypoints) | Explore HUD: named survey readout + Mark, waypoint markers, discovery toast and atlas | page |
| `ui-i18n` | off | [On](https://arcward.app/?flags=ui-i18n) · [Off](https://arcward.app/?flags=no-ui-i18n) | Options Language picker (Auto, EN/ES/FR/DE/JA), arcward.locale.v1 persistence, <html lang/dir> sync, and live HUD localization | page |
| `ui-mobile-layout` | **on** | [On](https://arcward.app/?flags=ui-mobile-layout) · [Off](https://arcward.app/?flags=no-ui-mobile-layout) | Phone overlay: one Menu button, survey readout top centre, thumb zones clear | page |
| `ui-onboarding-and-privacy` | **on** | [On](https://arcward.app/?flags=ui-onboarding-and-privacy) · [Off](https://arcward.app/?flags=no-ui-onboarding-and-privacy) | Arcward overlay with onboarding hints, survey reticle and telemetry notice | page |
| `ui-survey-callouts` | off | [On](https://arcward.app/?flags=ui-survey-callouts) · [Off](https://arcward.app/?flags=no-ui-survey-callouts) | Diegetic HTML-in-canvas / projected world-space survey callout pins on ground and arch (KeyI) | page |
| `ui-tool-dock` | off | [On](https://arcward.app/?flags=ui-tool-dock) · [Off](https://arcward.app/?flags=no-ui-tool-dock) | Command & Tool Dock (/) for 1-click access to active tools without corner pill clutter | page |
| `underground-caves` | **on** | [On](https://arcward.app/?flags=underground-caves) · [Off](https://arcward.app/?flags=no-underground-caves) | Subterranean bioluminescent mineral/fungal cavern glow pass and dynamic CaveReverb acoustic coupling | page + render |
| `upper-sprites` | off | [On](https://arcward.app/?flags=upper-sprites) · [Off](https://arcward.app/?flags=no-upper-sprites) | Nocturnal Mesospheric Red Sprites & Blue Jets (render pass) | render |
| `valley-inversion` | off | [On](https://arcward.app/?flags=valley-inversion) · [Off](https://arcward.app/?flags=no-valley-inversion) | Dawn & dusk mountain-valley radiation fog sea (render pass) | render |
| `valley-mist` | off | [On](https://arcward.app/?flags=valley-mist) · [Off](https://arcward.app/?flags=no-valley-mist) | Dawn/Dusk Low-Lying Valley & River-Basin Ground Mist (render pass) | render |
| `vista-hunts` | **on** | [On](https://arcward.app/?flags=vista-hunts) · [Off](https://arcward.app/?flags=no-vista-hunts) | The day's vista hunt: a clue to a place and an hour, a hint while you frame it, and a stamped postcard when your photo solves it | page |
| `volcanic-embers` | off | [On](https://arcward.app/?flags=volcanic-embers) · [Off](https://arcward.app/?flags=no-volcanic-embers) | Rising Volcanic Caldera Incandescent Embers & Ash Drift (render pass) | render |
| `warp-streaks` | off | [On](https://arcward.app/?flags=warp-streaks) · [Off](https://arcward.app/?flags=no-warp-streaks) | Pulse-drive peripheral velocity speed-lines & relativistic boost overdrive star-streaks during high-speed flight | page + render |
| `water-caustics` | off | [On](https://arcward.app/?flags=water-caustics) · [Off](https://arcward.app/?flags=no-water-caustics) | Shallow-Lagoon Sunlit Caustic Lattice Shimmer (render pass) | render |
| `waypoints` | off | [On](https://arcward.app/?flags=waypoints) · [Off](https://arcward.app/?flags=no-waypoints) | Azimuth compass strip, 6 curated ring landmarks, Shift+M pins & adaptive ETA via Alt+Shift+, | page |
| `weather` | **on** | [On](https://arcward.app/?flags=weather) · [Off](https://arcward.app/?flags=no-weather) | Synoptic weather telemetry HUD (Shift+W), live weather render bridge, and procedural rainfall & delayed thunder audio | page |
| `weather-coupled` | **on** | [On](https://arcward.app/?flags=weather-coupled) · [Off](https://arcward.app/?flags=no-weather-coupled) | World-coupled living storms: 3D wind-slanted rain/snow/dust sheets, directional sheet lightning, storm-front horizon darkening, and wet-basin sheen | page |
| `weather-precip` | **on** | [On](https://arcward.app/?flags=weather-precip) · [Off](https://arcward.app/?flags=no-weather-precip) | GPU rain streaks, snow crystals, desert dust sheets, wet-surface sheen, WCAG-safe lightning flashes, and synoptic barometer HUD | page + render |
| `web-pressure-signal` | **on** | [On](https://arcward.app/?flags=web-pressure-signal) · [Off](https://arcward.app/?flags=no-web-pressure-signal) | Recording of the machine’s compute pressure (nominal to critical) once a second next to frame times, on desktop Chrome; it changes nothing on screen | page |
| `webmcp` | off | [On](https://arcward.app/?flags=webmcp) · [Off](https://arcward.app/?flags=no-webmcp) | In-browser WebMCP (navigator.modelContext) agent perception, physics autopilot & Pause / Take Over pill (Alt+Shift+M) | page |
| `wind-ribbons` | off | [On](https://arcward.app/?flags=wind-ribbons) · [Off](https://arcward.app/?flags=no-wind-ribbons) | 3D atmospheric wind-streamline & ridge-lift ribbon (render pass) | render |
| `wingtip-trails` | off | [On](https://arcward.app/?flags=wingtip-trails) · [Off](https://arcward.app/?flags=no-wingtip-trails) | High-altitude glider & dirigible condensation contrails (render pass) | render |
| `world-file` | off | [On](https://arcward.app/?flags=world-file) · [Off](https://arcward.app/?flags=no-world-file) | Options gains "Your world": save everything you have made to one .arcward file, and load one back (add to your world or replace it) | page |
| `world-lab` | off | [On](https://arcward.app/?flags=world-lab) · [Off](https://arcward.app/?flags=no-world-lab) | World Lab (Alt+Shift+W): 1-click switcher for Open Ring, Closed Cylinder, Deep Cylinder & worldgen profiles | page |
| `world-markings` | off | [On](https://arcward.app/?flags=world-markings) · [Off](https://arcward.app/?flags=no-world-markings) | Discoverable surface markings, Stamp & Stencil Kit (KeyX), projected WebGPU decals, and private OPFS persistence | page + render |
| `world-screens` | **on** | [On](https://arcward.app/?flags=world-screens) · [Off](https://arcward.app/?flags=no-world-screens) | Hand-held 3D world atlas tablet, transit station departures boards (require ?flags=transit as well), and Flycycle/Ship cockpit panels (HTML-in-canvas when supported, falling back to plain panels cleanly) | page + render |
| `worldgen-notable-features` | off | [On](https://arcward.app/?flags=worldgen-notable-features) · [Off](https://arcward.app/?flags=no-worldgen-notable-features) | Debug post + score markers on notable features near the player | page |
| `year-scrub` | off | [On](https://arcward.app/?flags=year-scrub) · [Off](https://arcward.app/?flags=no-year-scrub) | Watch a year pass: a year dial in photo mode shows the view at any day of the year, plays the year, and saves it as a clip (a view only, no clock moves) | page |
| `zodiacal-band` | off | [On](https://arcward.app/?flags=zodiacal-band) · [Off](https://arcward.app/?flags=no-zodiacal-band) | Nocturnal Zodiacal Light Cone, Ecliptic Dust Band & Gegenschein (render pass) | render |

<!-- flags-doc:end -->
