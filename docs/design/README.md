# Design doc

Status: **draft 1, for Paul to edit.** Nothing here is locked unless a record in
`../decisions/` says `accepted`.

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
| [13-fast-travel.md](13-fast-travel.md) | Getting across a ring quickly: the numbers and the options |
| [14-threads-and-workers.md](14-threads-and-workers.md) | Which thread does what, how threads talk, and what shared memory requires |
| [15-province-themes.md](15-province-themes.md) | Rules for province themes and the first vivid set |
| [16-caves-and-underground.md](16-caves-and-underground.md) | Natural caves, the undercroft and starwells |

## The design in one page

- **The ring is a parameter, not a constant.** Every ring is described by a small
  `RingSpec` (star, radius, width, day mechanism, seed, and so on). A Niven-scale ring,
  a Culture-style orbital and a small Halo-sized ring are the same code with different
  numbers. This keeps the "Niven or something else" question open, and it is also what
  makes a universe of varied rings possible.
- **Scale is the central trade-off.** At true Niven scale the ring is so large that the
  ground looks flat and the far side is a thread in the sky. Small rings curve up
  visibly and dramatically but are less vast. The step 3 prototype should let Paul
  stand on several presets and choose by eye.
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
