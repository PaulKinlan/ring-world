# 05. Architecture

The first release is only a walk. The structure below costs little extra now and
avoids a rewrite when survival, multiplayer and travel arrive.

## Rules

1. **Simulation never touches rendering.** The simulation can run with no screen: in a
   worker, in a test, on a server.
2. **Single player is a local server.** The game always has a server side and a client
   side that talk through a message interface. In single player both run in the
   browser and the "network" is a function call. Multiplayer replaces that link with a
   real connection.
3. **The world is a seed plus changes.** All changes to the world are commands applied
   by the simulation, and each change is recorded against the chunk it touches.
4. **World generation is pure.** Given a ring spec and a position it returns data. No
   graphics, no browser APIs, no hidden state. It gives the same answer in the browser,
   in a worker and on a server.
5. **Content is data.** Biomes, province themes, plants, items and ring classes are
   described in data files that code reads, so adding one does not mean editing engine code.
6. **Ring specifics stay behind an interface.** Code asks "which way is down here?" and
   "what is the light here?" and never assumes a size or a day mechanism.

## Modules

```
core      maths, 64-bit ring coordinates, hashing and seeded random, RingSpec type
worldgen  pure functions: universe -> ring spec -> province -> chunk -> features
content   data definitions: ring classes, province themes, biomes, materials
sim       entities and systems, fixed time step, commands in, events out
transport canonical transport seam (@arcward/transport, packages/transport/src/port.ts): in-process ports, snapshots, and WebSocket/DO adapters
render    WebGPU: sky layer, terrain layers, atmosphere, later models and effects
ui        menus, HUD and in-world panels, written in HTML and CSS
obs       tracing, metrics, error and crash reporting (see 08); usable by every module
collector the Cloudflare Worker that serves the game and receives telemetry
app       page shell, input, settings, wiring
```

Allowed dependencies point downward only: `app` and `render` may use `sim` output,
`sim` uses `worldgen`, everything uses `core`. `sim` and `worldgen` never import `render`.

Proposed stack: TypeScript, Vite, a workspace of small packages, Vitest for tests.
Rendering, simulation and generation each run in workers, and sound in an
`AudioWorklet`; the thread layout and messaging rules are in 14. World generation gets "golden" tests: a
fixed seed must always hash to the same output.

## How each future feature lands

**Survival.** The simulation uses an entity and component model. Hunger, inventory,
crafting and building are new components, systems and content data. Digging and
building are decided (see 10): they use the terrain change path from rule 3, and all
terrain access goes through a terrain service so that a place can be a height field
or an edited volume.

**Multiplayer.** Because of rules 2 to 4, clients only need the ring spec, the changes
near them, and other players' state. A ring is far too big for one server process, so
the world is split by region, and a player is connected to the regions near them.
Hosting is Cloudflare (decision 0006): the planned shape is one small stateful server
per active region (a Durable Object), since a region with nobody in it costs nothing. Two requirements start now: generation must be bit-for-bit
identical across machines (so gameplay-relevant terrain is generated on the CPU, not in
GPU shaders, which may differ by vendor), and every place needs a stable address.

**Addresses and sharing.** Every ring and every place has a clean URL that fully
determines it, such as `/r/amber-hollow/tavu-mirel/4821.3,-112.8`. Opening it generates
the same place. The scheme is in 07. Later the same address also means "join me here".

**Travel between rings.** The universe is a set of star systems generated from the
universe seed, each with a ring spec. Because all ring-specific behaviour is behind
the ring spec (rule 6), going to another ring means loading a different spec. The
journey itself (seamless flight, or a transition) is a later design question; the
places travel would start from are noted in 01.

## UI

UI is written in HTML and CSS: it is quick to iterate on, accessible, and every tool
knows it. Where the browser supports the HTML-in-canvas API, the UI is drawn into the
WebGPU canvas itself, which allows in-world panels, UI that sits correctly behind and
in front of 3D objects, and effects applied to UI and scene together. Elsewhere the
same HTML is shown as an ordinary layer over the canvas.

HTML-in-canvas is experimental (a Chrome origin trial at the time of writing, with the
API still changing), so only the `ui` module touches it, and the overlay path is the
one that must always work.

## Performance, observability and parallel work

Performance budgets and the `obs` telemetry layer are in 08. The package rules that let
many agents work at once are in 09.

## Hosting

The game is hosted on Cloudflare (decision 0006). The client and demos are static files
served by Workers, with a preview deployment per branch. The Worker sends the
cross-origin isolation headers that shared memory needs (14), so everything the page
loads comes from the game's own origin. Large assets go in R2. Later,
multiplayer regions and saved world changes run in Durable Objects. Because server code
runs in the Workers runtime, `core`, `worldgen` and `sim` must use only standard web
APIs, with nothing specific to Node or to the browser page.

## Logging and records

Design decisions, work logs, assets and demos all live in this repo under the rules in
`AGENTS.md`, so that different tools can pick the work up without the conversation
history.
