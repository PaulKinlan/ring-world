# What we can learn from Wishcraft's "make a wish" building

Date: 2026-12-17. Asked by Paul: "have a look at wishcraft.world and see if there's anything
we can replicate (they have 'prompt things into existence', not a million miles away from our
agent building in the world)."

Status: **research notes and recommendations**. Nothing here is decided until Paul answers the
cards listed at the end; the answers get decision records in `docs/decisions/`.

Related: `docs/design/39-ai-sidekicks.md` (sidekicks, SK1 to SK7),
`docs/design/40-security-and-agent-threat-model.md`, `docs/design/10-digging-and-building.md`,
`docs/design/70-llm-wasm-decision-framework.md`.

We take ideas and techniques only. We do not copy their name, wording, art, menus or content.

## How this was researched

The public page at `https://wishcraft.world` (a "debug build" at the time) and the JavaScript
it ships to every visitor, read on 2026-12-17. No account, no private API calls. Anything below
marked *inferred* is read from client code, not confirmed by them.

## What Wishcraft does

A browser 3D sandbox, first person, where you type (or say) a wish such as "build a small
village around me", then select a house and say "make this taller".

| Area | What we saw |
| --- | --- |
| **Wish bar** | One text box always on screen (key `T`), a mic button (hold `Y`), a rotating example idea in the empty box, and a send button. Max 1,000 characters. |
| **Many wishes at once** | Each wish becomes a card in a small stack with phases: queued ("waiting for a free builder"), thinking, building, checking, granted, not built, oops, stopped. You can stop one. You can ask for the next thing while the first is still being built. Up to about six cards show. |
| **Streaming build** | `POST /api/generate` streams newline-delimited JSON. Parts of the build appear as they arrive, so the first change shows well before the wish is done. They log "first reply", "first change" and total time per wish. |
| **What the model writes** | Typed edit operations, validated with a schema before anything is applied: `add`, `update`, `remove`, `place`, plus game ops (`rule`, `var`, `area`, `mechanic`) and inventory ops (`give`, `take`, `tweak`, `heal`). Bad ops are skipped and reported as "N skipped", not fatal. |
| **What things are made of** | Entities built from primitives (box, cylinder, sphere, cone, plus extrude, lathe, prism, arch, tube, ramp), a material preset (matte, stone, wood, metal, glass, glow, water) and a named colour. Entities can carry behaviours (wander, guard, routine). Hard limits: about 400 entities and 10,000 copies per build. |
| **Code as an output** | *Inferred:* for big or repetitive wishes the model can write a short script. The server sends the script to the browser, which runs it in **QuickJS compiled to WebAssembly inside a Web Worker**, with the world snapshot as input, a 24 KB source limit and a 1.5 s deadline. The result goes back to the server. So layout maths (rows of houses, a ring of towers) is done by code, not by the model guessing coordinates. |
| **It looks at its own work** | After a build, the server asks the browser to render small snapshots of just the new thing (an offscreen preview renderer) and send the images back. The model then "looks over what it built" and can make refine passes ("fixing what looked off, pass 2"). |
| **It playtests games** | When a wish makes a game (objectives, scoring), an automatic playtest runs checks and reports passed, failed or incomplete. |
| **Blueprints library** | Finished designs are kept and searchable (`/api/blueprints?q=`). Players can place ready-made designs without a new model call. |
| **Wish memory and undo** | Recent wishes are remembered as context for the next. Stopping keeps what was built so far, with Ctrl+Z to undo. Select, move ("god hand") and delete work on any generated thing. |
| **Cost is visible** | A spend meter (key `K`) shows dollars per wish, tokens in and out, cache reads. They price several hosted models, so the model is chosen per wish or per setting. A `/api/warm` call primes the server (and its prompt cache) before you press send. |
| **Voice** | Speech to text, with an on-device model cached in the browser and a server key route for a hosted option. |
| **Sharing** | Publish a world to a link, a world list ("yours and shared ones"), rooms for playing together, save and open a world file. |
| **Engine** | A general JS 3D engine with a physics library, and an experimental Rust/WebGPU renderer behind a toggle. |

## How that compares with our sidekicks today

All 20 sidekick tasks (#4864 to #4883) are closed and wired behind `?flags=sidekick`. What we
have that they do not, and what they have that we do not:

| | Arcward sidekick (design 39) | Wishcraft |
| --- | --- | --- |
| Who acts | A drone in the world that flies over and does the work, visible to others | The world just changes |
| Brain | On-device Prompt API first, pluggable (Workers AI bridge, bring your own) | Hosted models only, paid per wish |
| What it can do | Move, follow, survey, terraform, dig down. **Cannot build yet** ("building parts for sidekicks" was left for later in 39) | Build almost anything from primitives, plus game rules |
| Output | One or a few tool calls through `find_tools` / `use_tool`, run by the sim | Hundreds of typed ops, or a script that makes them |
| Checking | Sim checks reach, protected zones, budget, owner | Schema check, then it looks at pictures of its own work and refines |
| Multiplayer safety | Hard rule: other players can never steer or read your agent (39 §9, 40) | Nothing stated |
| Look | Must meet the high fidelity bar (`/visual-quality`) | Toy-like primitives, which is fine for them |

The gap is clear: **our sidekick can shape land but cannot make things.** Wishcraft's whole
product is the making. Their techniques fill that gap well, as long as we keep our two hard
rules: raw WebGPU with our own renderer, and other players can never reach your agent.

## What is worth replicating

Ordered by value for effort. Effort is rough, in our task sizes (S about a day of agent work,
M a few days, L a wave).

### R1. Wishes as a queue of visible jobs (S to M, mostly UI)

Every sidekick request becomes a job card with phases (waiting, thinking, working, checking,
done, partly done, stopped), a stop button, and "say undo that" at the end. Several can be
queued; the drone works through them in order. This fits our existing task queue in
`packages/sim/src/sidekick/` and the sidekick panel. It makes a slow on-device model feel fine
because you can keep playing and keep asking.

### R2. Stream the plan, apply as it arrives (S)

Apply each validated op as soon as it arrives instead of waiting for the whole answer, and
measure "first reply", "first change" and total time per job as `sidekick.*` metrics (39 §8).
Skip a bad op and say "2 steps skipped" instead of failing the job.

### R3. Let the sidekick build: blueprints from our own parts (M to L)

The big one. Not Wishcraft's free primitives: they would break our visual bar. Instead:

- A **blueprint** is a small typed document: a list of placements of our own catalogued parts
  (`packages/sim/src/building/catalog.ts`, today 5 kinds: timber beam, stone wall, roof slate,
  alloy strut, shelter beacon) plus later our glTF models from the model pipeline, snapped to
  the 2 m building grid, with a size limit (the sim's `BUILDING_MAX_PARTS` is 512).
- New capabilities in the registry: `build.place_blueprint`, `build.describe` (what is at
  `@target`), `build.modify` ("make this taller" on a selected blueprint instance).
- New sidekick behaviour `build(blueprint, at)`: the drone flies over and places parts one by
  one with the existing building log, authored `agent:sidekick:<owner>:<n>`, so undo and
  rollback-by-author already work.
- The part catalogue needs to grow well past 5 kinds for this to be fun (floors, stairs,
  doors, windows, arches, posts, fences, bridges). That is content work the model pipeline
  can feed.

### R4. Code for layout, run in a sandbox (M)

For "a village", "a ring of lamps round the lake", the model writes a short layout function
instead of listing coordinates. It runs in **QuickJS-in-WebAssembly in its own worker**, with
no network, no DOM, a size cap, a time cap (about 1.5 s) and a part cap. Its only output is
blueprint placements, which then go through the same validator as R3. This is safe under our
CSP, which allows WebAssembly compilation but not JS `eval`. It needs a design 70 check
(module size, one worker spun up only when a script arrives, then thrown away). Most useful
with a strong hosted model; small on-device models rarely write good code.

### R5. Look at the result and fix it (S, we have most of it)

We already capture a small picture with every solo plan (#4871, SK1 b). Add one more capture
**after** a build job, framed on what was just built, and allow up to two refine passes
("the roof is floating, lower it"). Solo worlds only: on `/w/` shared worlds no pictures, as
39 §9.1 already says.

### R6. A blueprint library (M)

Every granted build can be saved as a blueprint you can place again for free, with no model
call. Search by tags. Solo and private first (browser storage through the save registry, then
your account in D1). Sharing blueprints between players later (see security).

### R7. Show what it costs (S)

If any hosted brain is used, show per-job tokens and cost, and a daily cap per player that the
server enforces. Warm the prompt cache when the wish bar opens. Not needed for the on-device
brain.

### R8. Selection as context (S)

"Make this taller", "paint that red", "move it left": the selected blueprint instance becomes
a bound reference (`@selected`) through the existing resolver (#4869), just like `@target`.

### Not worth copying

- Free primitives and named colours as the building material: below our visual bar.
- Game rules made by the model (`rule`, `mechanic`, playtest): interesting, but off our
  roadmap (survival, living ring, shared worlds). Park it.
- Server sends code to the client to run on the server's behalf: we would only ever run code
  the player's own sidekick asked for, in the player's own browser.
- A general JS 3D engine or physics library: against the raw WebGPU rule.

## Security: how this stays inside 39 §9 and 40

- **Blueprints are data, not text.** A blueprint holds part kind ids, grid positions,
  rotations and material ids. No free text reaches a brain from one. Names and tags that other
  players typed are aliased or dropped by the context card builder, as for ids today (#4860).
- **Only your own command starts a build.** On shared worlds, a build must trace back to a
  task id from your own input (39 §9.3). The model cannot decide on its own to build after
  reading the world.
- **Sandboxed scripts** see only a copied snapshot of your own job's area, can call nothing,
  and return only placements that pass the same validator. A shared blueprint never carries a
  script, only its finished placements.
- **Pictures** stay solo only. The refine pass (R5) is off on `/w/` shared worlds.
- **Shapes as a side channel.** A build is visible to others, so a confused agent could encode
  your data in shapes (39 §9.3). The owner-command trace plus rate limits from 37 cover this;
  the red-team suite (#4883) gets hostile blueprints and hostile build sites added.
- **Shared blueprint library** (later) is user-generated content: it needs the player-report
  and moderation path (#5898) before it opens.

## Fit with our stack

| Piece | Where it goes |
| --- | --- |
| Job cards, wish bar, selection | `apps/web` sidekick panel, house UI style (67) |
| Blueprint type, validator | `packages/core` (additive contract) and `packages/sim/src/building/` |
| `build` behaviour | `packages/sim/src/sidekick/` |
| Capabilities | `packages/capabilities` registry, so WebMCP and remote MCP get them too |
| Sandbox | New `apps/web` worker loading a QuickJS WebAssembly build on demand; dependency needs the 24-day age rule (`/dependencies-and-registry`) |
| Post-build capture | `packages/render` capture (#4871) |
| Hosted brain for builds, cost cap | `apps/collector` Worker (Workers AI or a hosted model through the bridge), D1 for spend and the library, R2 for blueprint files |

## Rough effort

| Step | Contents | Size |
| --- | --- | --- |
| 1 | R1 job cards + R2 streaming + R8 selection | about 3 tasks, S each |
| 2 | R3 blueprints and `build` behaviour with today's 5 parts | about 4 tasks, M |
| 3 | R5 look and fix + R6 private library | about 3 tasks, S to M |
| 4 | R4 sandboxed layout scripts | about 2 tasks, M, plus a design 70 check |
| 5 | R7 hosted brain with cost meter and cap | about 2 tasks, S to M |
| Content | More building parts (10 to 20 kinds) | model pipeline work, parallel |

## Questions for Paul (cards)

- **WC1. How far to go now:** (a) the cheap UX wins only, job cards, streaming, selection;
  (b) **recommended** let the sidekick build: steps 1 to 3 above, design first then tasks;
  (c) everything including sandboxed layout scripts and a hosted brain; (d) notes only.
- **WC2. Which brain builds:** (a) on-device only, small builds; (b) **recommended** on-device
  for commands, a hosted model through our Worker for builds, with a per-player daily cap and
  a cost meter; (c) bring your own brain only.
- **WC3. Blueprint sharing:** (a) **recommended** private first, sharing after moderation is
  ready; (b) shared library from the start.
