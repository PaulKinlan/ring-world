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
