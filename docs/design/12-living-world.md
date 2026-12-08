# 12. The living world: flora, fauna and ecosystems

Requirement from Paul (2026-12-07): plan how plants, creatures and the rest of the
living world are generated.

Status: **proposed, draft 1, for Paul to edit.** The open choices are listed at the end
(L1 to L5), each with a recommendation. Nothing here is built in the step 3 prototype
except what L5 says.

## What life is for

1. **Scale.** Trees, herds and flocks are things of known size. A forest that turns into
   a green stain and then a colour on the arch is one of the strongest ways to show how
   far away something is (see "What makes it feel big" in 04).
2. **Variety.** The ring spec already has a "life palette" field (03). Life is the
   quickest way for two rings, or two provinces, to feel different at a glance.
3. **Story without words.** A ring is an artefact (00, "Built by someone"). Its living
   things can show it: tended gardens, feral escapes, maintenance creatures still
   working, forests dying where the shadow plates have stalled.
4. **Later, survival.** Food, wood, fibre, danger. Designed for now, built later.

Non-goals for now: combat, taming, breeding, a full evolution simulation, and anything
that makes life depend on what happened while nobody was watching.

## Rules that life must follow

These come from decisions already made:

- **Deterministic (0008, 03).** The same link shows the same plants and the same kinds of
  creature in the same places, on every machine, for ever. Species are part of the
  generator version: changing how a species is generated changes the world, so it
  needs a new `gen` version once the game is public.
- **On demand, over a running ecology.** Individual plants and creatures exist only
  when someone is near enough to see them. What they are drawn from is the ring-wide
  ecology simulation (L3, decided), which runs everywhere at coarse resolution.
- **Seed plus changes (05).** A felled tree or a harvested bush is a change recorded
  against its chunk, like a dug hole. A wild creature is not saved unless something
  happens to it that must persist.
- **CPU for anything that matters, GPU for decoration (05).** Where a tree stands, how big
  it is and what it drops are computed on the CPU with our own exact maths (0013).
  Grass blades, leaf flutter and other things nobody can collide with may be generated
  on the GPU, where vendors may differ slightly.
- **Content is data (05, 09).** One body plan, one biome assemblage, one behaviour per
  file, found by folder scan.
- **Niven-inspired, not a recreation.** No species, names or lore from the books.

## How life is generated: a tree of life per ring

The core idea: each ring has its own small **tree of life**, generated from its seed.
Species are not rolled independently. They descend from a handful of lineages, so the
living things of one ring share a family look, the way every vertebrate shares a
skeleton plan. This is what stops procedural life looking like a random parts bin, and
it is what makes two rings feel like two different places.

```
ring spec
  -> biosphere (the ring's life palette)
       -> lineages        6 to 20 families, each with a body plan and traits
            -> species    variants of a lineage, adapted to a biome
  -> province
       -> assemblage      which species live here, how common, in what roles
            -> chunk
                 -> placements   this tree, this bush, this nest, this herd's range
```

Each level's seed is a hash of its parent and its own coordinates (03), so one species
can be generated without generating the rest of the ring.

### Biosphere: set by the ring

The biosphere is generated from the ring spec, and physics and lore push it around:

| Ring spec field | Effect on life |
| --- | --- |
| Star class | Leaf colour follows the light. Under a yellow star, greens; under a red dwarf, plants that absorb more of the spectrum and look dark, purple or near black. Plausible, then tinted for beauty (0011). |
| Gravity | Height and build. For a trunk that fails by buckling under its own weight, with the same wood (stiffness and density) and the same trunk diameter, the greatest height scales as h/h0 = (g/g0)^(-1/3) (01; keeping trunk proportions fixed instead scales as (g/g0)^(-1)). So at fixed diameter trees can be about 1.5 times taller at 0.3 g and about 0.87 times as tall at 1.5 g. Low gravity gives spindly trees and long-legged, light creatures; high gravity squat ones. |
| Day mechanism and length | Shadow squares make night fall in minutes, so plants close fast and creatures have sharp dusk routines. Orbital rings get familiar dawns. Artificial light can flicker or fail, and life near broken lights shows it. Long days favour plants that track light; short ones, plants that do not bother. |
| Ocean fraction | How much of the tree of life is aquatic, and how much is amphibious. |
| Age and condition | Pristine: curated, orderly, gardens. Weathered: wild but balanced. Failing: invasives, die-offs, monocultures, strange survivors. Wrecked: sparse hardy life around ruins and breaches. |
| Population | Empty rings have no tended life. Inhabited rings (later) have crops, livestock and pests. |
| Builder style | The engineered life (see below) matches the builders' look. |

### Lineages: where life came from

A lineage is a family with a body plan and a set of traits that its species vary:
colour palette, surface (bark, scale, fur, chitin, glassy), size range, symmetry,
silhouette rules, and for creatures limb count and gait family.

Lore (L4, decided by Paul on 2026-12-08): life is **native to the ring**. It arose and
evolved on the ring itself, after it was built, so every ring has its own unrelated
tree of life. Consequences:

- **Rings are very old.** Long enough for life to arise and diversify. This fits the
  first ring being old and failing (decision `2026-12-07-tone-varies-per-ring`).
- **The ring shaped evolution.** The lineages are adapted to things no planet has: the
  fixed overhead star or the sudden plate nights, the rim walls, the thin soil over the
  foundation (10), spill mountains, breaches leaking air. These are the sources of a
  ring's strangest life, and the place to look for signature species.
- **Life and the builders' works meet.** Life grows into, over and through the
  machinery and ruins, and may depend on it (warmth from buried conduits, water from
  drainage), without having been put there. How life first arose (seeded chemistry,
  accident, or left open) is a lore question for later.
- **The generator** creates a root and branches it: a few deep lineages split early by
  habitat (sea, land, air, the walls), and their descendants spread into biomes. Depth
  of the tree is a ring spec property tied to the ring's age.

### Species: lineage plus biome

A species is its lineage's parameters, adjusted by rules for the biome it lives in
(dry makes leaves small and waxy, cold makes creatures round and furred, and so on),
plus a small seeded mutation. Each province picks species from the ring's lineages by
fit to its climate, so neighbouring provinces share some species and differ in others,
and the change across a border is gradual.

Species names are generated from the ring's own sound rules, the same machinery as
sector names (07), so a ring's place names and creature names sound related.

### Assemblages: the ecosystem in a province

An assemblage lists the species of a province with their abundance and their role:
producer, grazer, browser, predator, scavenger, pollinator, decomposer, filter feeder.
Roles drive placement and behaviour (grazers where the producers are, predators near
grazers), and later they drive survival (what you can eat, what might eat you). The
generated assemblage is the ecology's starting state; the simulation below moves it on.

### The ecology simulation, everywhere

Decided by Paul on 2026-12-08 (L3): the ecosystem is simulated across the whole ring,
not only near players. Proposed shape, so that it stays affordable and reproducible:

- **Two scales.** A coarse **ecology grid** covers the whole ring and holds numbers,
  not individuals: for each cell, the population of each species and plant cover by
  type. Near players, individuals are drawn from those numbers, and what happens to
  individuals (hunting, felling, a herd driven off) is summed back into the cell.
- **Cell size by ring class.** Chosen so the whole grid stays small. A great ring
  (about 10^9 km round, 1.6 million km wide) at 100,000 km cells is about 10,000 by 16
  cells; with 30 species that is about 5 million numbers. Small rings can use far
  finer cells. To be tuned by measurement.
- **The model.** Each step: growth, consumption along food-web links, death, and spread
  to neighbouring cells, driven by each cell's climate, day and night, and damage.
  Classic predator and prey equations with migration, in fixed-point integer maths so
  every machine gets the same numbers (0013).
- **What players notice: seasons and migrations** (decided by Paul on 2026-12-08,
  decision `2026-12-08-seasons-and-migrations`). Herds move between provinces and
  plants spread or retreat over hours of play, and the ring has seasons that drive
  them. Species change only in numbers and range: there is no evolution, so a ring's
  tree of life is fixed by its seed.
- **Seasons per ring.** Each ring's spec gets a season cycle, generated like its day
  scheme: orbital rings from axis tilt and orbit; shadow-square rings from a slow
  pattern in the plates (nights that lengthen and shorten over the season), which the
  builders may have designed; artificial-light rings from whatever the lights do. A season is a
  few hours to a few days of game time, so a player sees at least one change in a long
  session.
- **Clock.** The grid steps on game time often enough that migrations and spread are
  visible within an hour of play (about once per game minute to start, tuned so a herd
  crosses a province in a season). Steps are spread over frames in a worker, and never
  block a frame.
- **Starting state.** A new ring starts from the generated assemblages, pre-run to a
  rough balance. That state is what an `/r/` link always opens to, so links still show
  the same world (0008). As time passes the ecology moves away from it.
- **Saved state.** Once a world has run, its ecology grid is part of its saved state,
  alongside chunk changes. It is a few megabytes at most and compresses well.
- **Multiplayer.** One authority steps the grid for a shared world (a Durable Object, or
  a small set by sector band), and publishes cell numbers to region servers. Clients
  only need the cells near them.
- **What becomes possible.** Seasonal herds migrating across provinces, flowering and
  die-back that sweeps across the land, a predator boom and bust
  you can witness, an invasive plant visibly spreading as a colour change on the arch,
  die-off where shadow plates have stalled, and player hunting or burning having effects
  far beyond where they stood.

### Placement

- Each chunk scatters plants with seeded, density-driven sampling that reads the
  climate fields, slope, soil depth (10), distance to water and the assemblage.
- Placement is stable at every level of detail: the far version of a forest is drawn
  from the same density field the near trees are placed from, so the forest does not
  move as you walk towards it.
- Creatures are placed as ranges, not individuals: each herd, flock or nest has a home
  range generated from the chunk seed. Individuals are created only when a player is near.

## Geometry: how plants and creatures get their shape

There is no modelling pipeline yet, so everything starts procedural. The question for
Paul is how far to go before adding authored parts (L2).

### Plants (procedural)

- **Trees and large plants:** grown from rules, using branching grammars or space
  colonisation driven by species parameters. Each species generates a few shape variants
  in a worker when first needed; individual trees are instances of a variant with
  seeded scale, lean and colour. Leaves are cards or small meshes from a per-lineage set.
- **Ground cover:** grass and small plants are drawn on the GPU in the near field
  (decoration only).
- **Level of detail:** full mesh near; then simplified mesh; then pre-rendered
  impostors (a texture of the tree from many angles); then just colour and texture in the
  terrain; then a tint in the arch. Each step is a fade, never a pop.
- **Motion:** wind sway and leaf flutter in the vertex shader, driven by the weather.

### Creatures (procedural first)

- **Body:** a skeleton generated from the lineage's body plan (spine, limb count, limb
  proportions, neck and tail), and a skin built round it from smooth primitives
  (lofted tubes and blended shapes) with lineage surface materials.
- **Animation:** procedural. A gait generator chooses foot timing from limb count and
  speed, feet are placed on the real terrain with inverse kinematics, and the body
  follows. No keyframes are needed, which suits thousands of generated body shapes and
  uneven ground.
- **Far away:** flocks and herds become point sprites, then nothing. Very large fliers
  or floaters may be visible from tens of kilometres and are good scale markers.
- **Authored parts later:** the same skeleton format can take authored heads, shells or
  frills from a kit when a modelling pipeline exists (Blender or otherwise), without
  changing how creatures are generated.

## Behaviour and simulation

- **Behaviour by role and lineage:** a small set of behaviours (graze, flock, flee,
  hunt, roost, follow the dusk) combined per species. Behaviours are data, one per file.
- **Level of detail for behaviour:** full agents near the player (a few hundred metres);
  herds simulated as one moving group further out; beyond that only the deterministic
  "where is this herd at this time" function, so a herd seen from a hill is where it
  would be if you walked there.
- **Drawn from the ecology grid:** where a herd ranges, how many animals it has and
  what is in flower come from the cell numbers plus the seed and the clock, so every
  player near the same place sees the same thing.
- **Baseline and overrides:** that is the baseline. When a player scatters or hunts a
  herd, the active simulation holds an override for it. Once nobody is near, the herd
  eases back to its baseline path over a set time and the override is dropped. Lasting
  effects, such as animals killed, are summed into the ecology grid.
- **Signature behaviours for a ring:** life that reacts to the ring's strangeness, such
  as fliers that ride the shadow edge at nightfall, or plants that turn together as the
  plates pass. These are the moments to design for.
- **Multiplayer:** the region server (05) owns creatures near players. Everything far
  away comes from the ecology grid, so it needs little network traffic.

## Survival hooks (later, designed now)

- Harvesting and felling are changes recorded per chunk. Regrowth follows the plant
  cover in that cell's ecology, so a cut forest grows back if the ecology allows.
- Species carry data for later use: what they drop, whether they are edible, whether
  they are dangerous. Empty until survival is designed.
- Hunting or killing a creature removes that individual and lowers its cell's numbers.
  Over-hunting can crash a population, and the effect spreads through the food web.

## Performance

Proposed budgets, to be corrected by measurement (08):

| Item | Starting budget |
| --- | --- |
| Generating one plant species variant | Under 20 ms in a worker, cached |
| Placing plants for one near chunk | Under 2 ms in a worker |
| Vegetation draw cost | Inside the 8 ms GPU budget, through instancing and impostors |
| Full creature agents | 100 on laptop quality, 400 on desktop, as a starting cap |
| Creature simulation | Inside the 2 ms simulation step |
| Ecology grid step | In a worker, spread over frames; a whole-ring step under 200 ms of worker time on laptop quality |

Benchmark scenes: a dense forest walk, a grassland with a large herd, and a view across
a forested province to the arch.

## Where the code goes (09)

```
content/life/body-plans/     one file per body plan
content/life/biomes/         one file per biome adaptation rule set
content/life/behaviours/     one file per behaviour
worldgen/life/               biosphere, lineages, species, assemblages, placement
sim/ecology/                 the ring-wide ecology grid and its step
render/vegetation/           plant meshes, impostors, ground cover, wind
render/creatures/            creature skins and skinning
sim/creatures/               agents, herds, gait and behaviour
```

Each gets a workbench: a page that grows one species from a seed, or shows one herd
walking on test terrain. Golden tests fix each species generator's output by hash.

## Open decisions

These are Paul's. Each has a recommendation.

**L1. How alien is life?**
a) Earth-like everywhere with alien touches. b) Strangeness generated per ring, from
familiar to very alien. c) Always alien.
**Decided by Paul on 2026-12-08: b** (decision `2026-12-08-life-strangeness-per-ring`).
Each ring's seed sets how alien its life is, using the same strangeness value as its
provinces (decision `2026-12-08-province-strangeness-per-ring`). The first ring is
fairly familiar, so its strangeness comes from the sky and the ruins.

**L2. How creatures get their shape.**
a) Fully procedural bodies and animation. b) An authored kit of parts assembled by the
generator. c) Procedural now, built so authored parts can be added later.
**Decided by Paul on 2026-12-08: c** (decision `2026-12-08-creatures-procedural-first`).

**L3. How deep the ecosystem simulation goes.**
a) Rules only: roles decide placement and behaviour, populations recover by rule.
b) A running population simulation (predators, prey, spread of plants) near players.
c) A full simulation everywhere.
**Decided by Paul on 2026-12-08: c** (decision `2026-12-08-ecology-simulated-everywhere`).
Shape proposed in "The ecology simulation, everywhere".

**L4. Where life came from (lore).**
a) Stocked by the builders from origin worlds, plus engineered and adapted lineages.
b) All engineered. c) Native life the ring grew itself.
**Decided by Paul on 2026-12-08: c** (decision `2026-12-08-life-native-to-the-ring`).

**L5. How much life is in the step 3 prototype.**
a) None: terrain and sky only. b) Trees and ground cover as scale markers. c) Trees and
one simple creature.
**Decided by Paul on 2026-12-08: b** (decision `2026-12-08-trees-in-first-prototype`).
Trees and ground cover go into the first walkable prototype as scale markers;
creatures come with the ecology grid.
