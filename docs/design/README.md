# Design doc

Status: **living document.** Sections change as the build teaches us things; nothing
here is locked unless a record in `../decisions/` says `accepted`. Where things are in the
build, and which milestone comes next, is in the top-level `README.md`. How to find open
questions and decisions is in `../README.md`.

Numbers 17 to 19 are unused. Check open pull requests before you pick a new number.

| File | Topic |
| --- | --- |
| [00-vision.md](00-vision.md) | What we are making, and what we are not making yet |
| [01-physics-and-scale.md](01-physics-and-scale.md) | Ring physics, the numbers, and what you would actually see |
| [02-star-and-day-night.md](02-star-and-day-night.md) | Where the star goes and how day and night work: three schemes, generated per world |
| [03-procedural-generation.md](03-procedural-generation.md) | Variety inside one ring, and a universe of rings |
| [04-rendering.md](04-rendering.md) | How to draw something this large in WebGPU |
| [05-architecture.md](05-architecture.md) | Code structure that leaves room for survival, multiplayer and travel |
| [06-open-decisions.md](06-open-decisions.md) | The choices that are Paul's to make, each with a recommendation |
| [07-world-addresses.md](07-world-addresses.md) | Clean, shareable URLs for rings and places |
| [08-performance-and-observability.md](08-performance-and-observability.md) | Performance budgets, tracing, error and crash reporting, local and on Cloudflare |
| [09-parallel-development.md](09-parallel-development.md) | Structure so many agents can work at once with fast checks and no merge pain |
| [10-digging-and-building.md](10-digging-and-building.md) | Editable terrain and player-built structures |
| [11-name-shortlist.md](11-name-shortlist.md) | Candidate names for the game, with first availability checks |
| [12-living-world.md](12-living-world.md) | Native biospheres, lineages, ring-wide ecology simulation, seasons and migrations |
| [13-fast-travel.md](13-fast-travel.md) | Getting across a ring quickly: the numbers and the options |
| [14-threads-and-workers.md](14-threads-and-workers.md) | Which thread does what, how threads talk, and what shared memory requires |
| [15-province-themes.md](15-province-themes.md) | Rules for province themes and the first vivid set |
| [16-caves-and-underground.md](16-caves-and-underground.md) | Natural caves, the undercroft and starwells |
| [20-core-loop.md](20-core-loop.md) | What a player does before survival exists: survey, travel, discover, share |
| [21-player-movement-and-camera.md](21-player-movement-and-camera.md) | Camera, movement, the character controller, and precision far from the origin |
| [22-multiplayer.md](22-multiplayer.md) | Authority, edit sync, persistence, players per region, moderation |
| [23-weather-atmosphere-water.md](23-weather-atmosphere-water.md) | Weather as a function of place and time, air inside the rim walls, seas and rivers |
| [24-streaming-and-lod.md](24-streaming-and-lod.md) | What is generated when, from walking speed to tube rides, and caching |
| [25-audio.md](25-audio.md) | Ambience, spatial sound and music on the AudioWorklet |
| [26-input-and-devices.md](26-input-and-devices.md) | Actions and bindings, keyboard and mouse, gamepad, touch later |
| [27-survival.md](27-survival.md) | Needs, hazards, inventory, crafting, building progression (later) |
| [28-lore-and-discovery.md](28-lore-and-discovery.md) | Generated ring histories, an authored thread across rings, the builders' script |
| [29-leaving-the-ring.md](29-leaving-the-ring.md) | Rim ports, system space and travel between rings (later) |
| [30-accessibility.md](30-accessibility.md) | Comfort, flashing limits, seeing, hearing, motor and screen readers |
| [31-onboarding.md](31-onboarding.md) | The first five minutes, fresh start and shared links |
| [32-telemetry-privacy.md](32-telemetry-privacy.md) | What telemetry collects, what it never does, and how to turn it off |
| [33-visual-target.md](33-visual-target.md) | The visual bar (No Man's Sky class), ten pillars with checks, art direction, reference views |
| [34-rendering-pipeline.md](34-rendering-pipeline.md) | The M1.5 frame: passes, targets, techniques per pillar, quality tiers and GPU budgets |
| [35-water.md](35-water.md) | Rivers, lakes, seas and waterfalls; where water goes on a ring; water that moves when players dig; how water is drawn |
| [36-oneill-cylinders.md](36-oneill-cylinders.md) | Parametric closed O'Neill cylinders (`ends`, `bands`), presets, and URL overrides |
| [37-mcp-webmcp-and-shared-worlds.md](37-mcp-webmcp-and-shared-worlds.md) | MCP & WebMCP agent explorers, dual-channel perception, autopilot, Level-5 2,048 m sharding, and 3-phase shared worlds |
| [38-chrome-capabilities.md](38-chrome-capabilities.md) | Progressive Chrome platform capabilities roadmap: Crash Reporting & LoAF, scheduling/WebGPU, modern CSS HUD & a11y, immersion/WebCodecs, and Built-in AI/WebMCP |
| [39-ai-sidekicks.md](39-ai-sidekicks.md) | AI sidekicks (draft): one capability registry for every surface, tool search, sim-side sidekick behaviours, on-device brain and voice, pluggable brains, cross-player security |
| [40-security-and-agent-threat-model.md](40-security-and-agent-threat-model.md) | Security threat model: other players must never steer or read your agent; identity, endpoints, admin, audits |
| [41-webxr-feasibility.md](41-webxr-feasibility.md) | WebXR (VR headsets) feasibility study: platform status, what the renderer, threads, HUD and input would need, risks and a phased plan. Nothing planned |
| [42-hdr-sky.md](42-hdr-sky.md) | Idea W1 (proposed, nothing built): On an HDR screen the star, the lit arch and the eclipse diamond ring are truly bright; standard screens are unchanged |
| [43-magic-window.md](43-magic-window.md) | Idea W2 (proposed, nothing built): on a phone, hold it up and turn around to look at the arch, as if the phone were a window onto the ring |
| [44-screens-in-the-world.md](44-screens-in-the-world.md) | Idea W4 (proposed, nothing built): transit boards, craft cockpits and a hand-held atlas that are real HTML drawn into the 3D scene |
| [45-cool-before-it-stutters.md](45-cool-before-it-stutters.md) | Idea W5 (proposed, nothing built): graphics step down when the laptop starts to labour, before frames drop |
| [46-the-ring-keeps-time.md](46-the-ring-keeps-time.md) | Idea W6 (built behind `ring-alerts`): upcoming eclipses, migrations and storms at the places you care about, in the game and as notifications |
| [47-bring-your-own-hardware.md](47-bring-your-own-hardware.md) | Idea W7 (proposed, nothing built): play echo stones and wind chimes from a MIDI keyboard; fly with a flight stick |
| [48-keep-your-world.md](48-keep-your-world.md) | Idea W8 (proposed; save registry built): saves the browser will not clear, and one file you can export, back up or hand to a friend |
| [49-field-notes-from-a-photo.md](49-field-notes-from-a-photo.md) | Idea W9 (proposed, nothing built): take an in-game photo and get a short naturalist's note about what is in view, written on the device |
| [50-reach-more-machines.md](50-reach-more-machines.md) | Idea W10 (proposed, nothing built): run on older Android phones and Linux setups where full WebGPU is not available |
| [51-ring-of-the-day.md](51-ring-of-the-day.md) | Idea G1 (proposed, nothing built): everyone gets the same new ring each day; its shared atlas fills in over 24 hours, then it is kept as a gallery |
| [52-signal-fires-on-the-arch.md](52-signal-fires-on-the-arch.md) | Idea G2 (proposed, nothing built): light a fire and it shows as a point of light on the arch for everyone on the ring |
| [53-first-lap.md](53-first-lap.md) | Idea G3 (proposed, nothing built): walk all the way round a small ring and arrive back at your own cairn, which you watch coming down the arch towards you |
| [54-the-arch-telescope.md](54-the-arch-telescope.md) | Idea G4 (proposed, nothing built): zoom into any point on the arch, see its terrain, weather and daylight, pin it and travel there |
| [55-repairs-you-can-see-from-anywhere.md](55-repairs-you-can-see-from-anywhere.md) | Idea G5 (proposed, nothing built): fix a dead light segment or a stalled shadow plate and the change shows in the sky for the whole ring, for good |
| [56-seed-carrying.md](56-seed-carrying.md) | Idea G6 (being built behind `seed-carrying`): gather seeds in one province and plant them in another; groves grow by the ecology rules and show as colour on the arch |
| [57-vista-hunts.md](57-vista-hunts.md) | Idea G7 (proposed, nothing built): a daily generated assignment: find the place where an eclipse lines up with a waterfall |
| [58-follow-the-migration.md](58-follow-the-migration.md) | Idea G8 (proposed, nothing built): travel with a herd or flock across provinces for a season, as a journey with a beginning and an end |
| [59-watch-a-year-pass.md](59-watch-a-year-pass.md) | Idea G9 (proposed, nothing built): sit on a ridge and scrub time through seasons, not only through a day |
| [60-the-hull-walk.md](60-the-hull-walk.md) | Idea G10 (proposed, nothing built): go through the foundation to the outside of the ring and walk under the stars, with spin trying to throw you off |
| [61-ring-time.md](61-ring-time.md) | Ring time (decided, not built): every ring keeps real time; pause, speed and jump become a preview with "Return to now" |
| [62-the-land-through-the-year.md](62-the-land-through-the-year.md) | The land through the year (planned, not built): one season look in the frame uniforms that trees, ground cover, terrain and water read, so the land greens, browns and whitens |
| [63-localization-and-device-keys.md](63-localization-and-device-keys.md) | Device-aware keyboard labels (shipped in #5014) and UI language localization (message catalog, lazy locale packs, `Intl` formatting, Options language picker) |
| [64-perf-dashboard-and-hill-climbing.md](64-perf-dashboard-and-hill-climbing.md) | Long-term performance engine (#5376): hardware-tiered budgets, WAT/WASM vs JS/TS decision harness, Karpathy-style BAAB/ABBAABBA hill-climbing loop + ledger, and self-contained HTML dashboard |
| [65-client-first-layering-and-transport.md](65-client-first-layering-and-transport.md) | Client-first / server-offload layering (Tier 0 offline client, Tier 1 edge persistence, Tier 2 pluggable real-time transport over `@arcward/transport`) |
| [66-html-in-canvas-glass-hud.md](66-html-in-canvas-glass-hud.md) | Shader-composited HTML-in-Canvas frosted-glass HUD (`#5378`): progressive enhancement over real DOM with adaptive WCAG AA scrims and `<= 0.15 ms` active GPU budget |
| [67-ui-house-style.md](67-ui-house-style.md) | UI house style: `--aw-*` design tokens, typography, spacing, z-index ladder, components, and HUD do/don't rules (`#5335`) |
| [68-r2-media-and-sourcemaps.md](68-r2-media-and-sourcemaps.md) | R2 public media offload (`assets.arcward.app`, COEP/CORP headers) and private 30-day sourcemaps loader (`#5451`, `#5421`) |
| [69-public-changelog-and-benchmarks.md](69-public-changelog-and-benchmarks.md) | Public `/changelog` (static + RSS + JSON with clickable world links) and public `/benchmarks` (Metal 3, full-game JS/TS vs. WASM lifecycle & residency, cold-boot diet, `k >= 5` community tiers, `/bench/phone/` CTA; Wave 37 `#5626`–`#5630`, held) |
| [70-llm-wasm-decision-framework.md](70-llm-wasm-decision-framework.md) | Objective LLM WebAssembly vs. JS/TS decision framework: full-lifecycle fetch/parse/compile/residency model, `N_amortize` break-even, 176-module empirical case study, and Wave 38 full-game benchmark plan |
| [71-offline-nano-banana-pbr-asset-forge.md](71-offline-nano-banana-pbr-asset-forge.md) | Offline Nano Banana 3 PBR Asset Forge (Wave 39, accepted): colour-free height/relief-to-BC5 KTX2 terrain surfaces (`13 -> 19`), tintable Meshopt fauna UV skins, and Rule 5 provenance |
| [72-spore-procedural-uniqueness-and-world-experiences.md](72-spore-procedural-uniqueness-and-world-experiences.md) | Wave 40 (accepted): Spore-style modular creature synthesis (`MorphologyGenome` + spline-kit assembler), procedural alien flora & ring-seeded province mutations, core-integrated ring-native micro-ecologies & Serenity Director (`Life Density`), and Signature World Experiences with diegetic horizon pull |
| [73-lean-zero-dep-build-and-worktree-architecture.md](73-lean-zero-dep-build-and-worktree-architecture.md) | Wave 41 (Tier 1 + Tier 2 accepted, Tier 3 RFC): worktree disk/cache relief (shared bounded `<= 512 MB` Vitest/Vite cache, `pnpm clean:caches`, ephemeral collector test state, `enableGlobalVirtualStore`, `workerd`/`miniflare` dedupe) and 3P tooling removal (`yaml` -> 0 runtime deps, native DAG runner replacing `turbo`, direct dev proxy replacing `@cloudflare/vite-plugin`); Tier 3 `node:test` + raw CDP RFC |
| [74-logic-bench-runner-and-organic-geometry.md](74-logic-bench-runner-and-organic-geometry.md) | Waves 43–45 (accepted, `Refs #5853–#5857`): unified `@arcward/perfkit` `ABBA` logic benchmark & `pnpm bench:logic` cross-subsystem scoreboard (`public-export` ingestion), zero-Blender `mesh-ops` welding/crease-normals/Bézier lathe/edge-bevel + bounded WAT `v128` SIMD, smooth artifacts & hero landmarks, GPU terrain $C^1$ normals + curvature-biased CDLOD, Wave 44 versioned smooth-terrain generator default & stylized Ringworld Explorer suit |
| [75-survival-mode.md](75-survival-mode.md) | Survival mode: how it feels, needs, death, time away, the ring as the difficulty (accepted 2026-12-13; tasks #5958-#5967) |
| [76-topopolis-biosphere-and-infrastructure.md](76-topopolis-biosphere-and-infrastructure.md) | Topopolis double-shell habitat engineering (`0.86 g`, `91.4 m` outer bearing gap, `4` stays, `R/3` baffles, helical maglev, `4..18 m` regolith), alternating 4-river freshwater hydrology, and stacked multi-scale biosphere simulation architecture |
| [77-sidekick-building.md](77-sidekick-building.md) | Sidekick building: job cards, streamed steps, blueprints from catalogued parts, `@selected`, sandboxed layout scripts, look and fix, private library, hosted build brain with a cap (scope accepted 2026-12-17; WC2 option (b) accepted 2026-12-19; waves 57-60) |
| [78-non-webgpu-mobile-fallback.md](78-non-webgpu-mobile-fallback.md) | Non-WebGPU mobile fallback renderer (Option A accepted 2026-12-20, `#7294`): scoped lazy-loaded raw WebGL2 traversal (`@arcward/render-webgl2`, 0 B on WebGPU boot, 4 passes at 30 fps mobile budget behind `?flags=webgl2-fallback`); waves 61-64 |
| [79-moments-with-friends.md](79-moments-with-friends.md) | Moments with friends (built): one sky in shared worlds, a wave, a light held up, and a dawn watched together |
| [80-fly-along-the-arch.md](80-fly-along-the-arch.md) | Fly along the arch: look up, hold E, fly there in one unbroken move, then look back at the start (on by default, earned by walking to three landmarks, 2026-12-22) |
| [82-arrival-and-ring-pulse.md](82-arrival-and-ring-pulse.md) | The quiet arrival (the ring's name over the view, in `first-light`) and the ring pulse (light sent round the arch, `?flags=ring-pulse`) |

## The design in one page

- **The ring is a parameter, not a constant.** Every ring is described by a small
  `RingSpec` (star, radius, width, day mechanism, seed, and so on). A Niven-scale ring,
  a Culture-style orbital and a small Halo-sized ring are the same code with different
  numbers. This keeps the "Niven or something else" question open, and it is also what
  makes a universe of varied rings possible.
- **Scale is the central trade-off.** At true Niven scale the ring is so large that the
  ground looks flat and the far side is a thread in the sky. Small rings curve up
  visibly and dramatically but are less vast. The M1 prototype let Paul stand
  on several presets and choose by eye (he chose the small ring first).
- **One world function, many resolutions.** The world is `f(seed, position, detail)`.
  The same low-frequency layers draw the arch in the sky and the ground under your
  feet, so what you see overhead is really there and can be walked to.
- **Nothing is stored except changes.** A ring has millions of Earths of area. Terrain
  is generated on demand from the seed. Only player changes are saved.
- **Simulation is separate from rendering, and shaped like a server from day one.**
  Single player runs a local in-browser "server". Multiplayer later swaps the
  transport, not the game.
- **Inspired by Niven, not a recreation.** The physics idea is shared; names, places,
  lore and look will be our own.
