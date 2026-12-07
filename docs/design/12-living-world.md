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
- **On demand.** Nothing alive exists until someone is near enough to see it.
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
| Gravity | Height and build. For a trunk that fails by buckling under its own weight, with the same wood (stiffness and density) and the same trunk proportions, the greatest height scales as h/h0 = (g/g0)^(-1/3). So trees can be about 1.5 times taller at 0.3 g and about 0.87 times as tall at 1.5 g. This relation should move into 01 in its own change. Low gravity gives spindly trees and long-legged, light creatures; high gravity squat ones. |
| Day mechanism and length | Shadow squares make night fall in minutes, so plants close fast and creatures have sharp dusk routines. Orbital rings get familiar dawns. Artificial light can flicker or fail, and life near broken lights shows it. Long days favour plants that track light; short ones, plants that do not bother. |
| Ocean fraction | How much of the tree of life is aquatic, and how much is amphibious. |
| Age and condition | Pristine: curated, orderly, gardens. Weathered: wild but balanced. Failing: invasives, die-offs, monocultures, strange survivors. Wrecked: sparse hardy life around ruins and breaches. |
| Population | Empty rings have no tended life. Inhabited rings (later) have crops, livestock and pests. |
| Builder style | The engineered life (see below) matches the builders' look. |

### Lineages: where life came from

A lineage is a family with a body plan and a set of traits that its species vary:
colour palette, surface (bark, scale, fur, chitin, glassy), size range, symmetry,
silhouette rules, and for creatures limb count and gait family.

Lore proposal (L4): the builders stocked the ring. Lineages come in three kinds, and
the mix is generated per ring:

- **Stocked:** brought from one or more origin worlds. Several origin worlds on one
  ring give clearly separate families side by side.
- **Engineered:** designed to keep the ring working. Soil binders, rim-wall climbers,
  filter feeders in the seas, slow grazers that crop vegetation off machinery. On a
  failing ring some still do their jobs, and some have gone feral.
- **Adapted:** lineages that have changed since stocking to fill niches the builders
  left empty, such as the rim walls, breaches and the cold spill mountains.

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
producer, grazer, browser, predator, scavenger, pollinator, decomposer, and engineered
roles such as tender or filter. Roles drive placement and behaviour (grazers where the
producers are, predators near grazers), and later they drive survival (what you can eat,
what might eat you). This is an ecosystem as a set of rules, not a running population
simulation (L3).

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
- **Time-based, not stored:** where a herd is, what is in flower and whether a nest is
  occupied are functions of the seed and the ring's clock, so they need no saved state
  and agree for every player.
- **Baseline and overrides:** that function is the undisturbed baseline. When a player
  scatters or hunts a herd, the active simulation holds an override for it. Once nobody
  is near, the herd eases back to its baseline path over a set time and the override is
  dropped. Lasting effects, such as an animal killed, are recorded as changes.
- **Signature behaviours for a ring:** life that reacts to the ring's strangeness, such
  as fliers that ride the shadow edge at nightfall, or plants that turn together as the
  plates pass. These are the moments to design for.
- **Multiplayer:** the region server (05) owns creatures near players. Everything far
  away is the deterministic function, so it needs no network traffic.

## Survival hooks (later, designed now)

- Harvesting and felling are changes recorded per chunk, with regrowth computed from
  time, so a cut forest grows back without anyone simulating it.
- Species carry data for later use: what they drop, whether they are edible, whether
  they are dangerous. Empty until survival is designed.
- Hunting or killing a creature removes that individual; its herd's numbers recover over
  time by rule. Nothing models population crashes across a province (L3).

## Performance

Proposed budgets, to be corrected by measurement (08):

| Item | Starting budget |
| --- | --- |
| Generating one plant species variant | Under 20 ms in a worker, cached |
| Placing plants for one near chunk | Under 2 ms in a worker |
| Vegetation draw cost | Inside the 8 ms GPU budget, through instancing and impostors |
| Full creature agents | 100 on laptop quality, 400 on desktop, as a starting cap |
| Creature simulation | Inside the 2 ms simulation step |

Benchmark scenes: a dense forest walk, a grassland with a large herd, and a view across
a forested province to the arch.

## Where the code goes (09)

```
content/life/body-plans/     one file per body plan
content/life/biomes/         one file per biome adaptation rule set
content/life/behaviours/     one file per behaviour
worldgen/life/               biosphere, lineages, species, assemblages, placement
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
Recommended: b, matching tone and condition varying per ring (decision
`2026-12-07-tone-varies-per-ring`), with the first ring fairly familiar so its
strangeness comes from the sky and the ruins.

**L2. How creatures get their shape.**
a) Fully procedural bodies and animation. b) An authored kit of parts assembled by the
generator. c) Procedural now, built so authored parts can be added later.
Recommended: c. Nothing waits on a modelling pipeline, and the skeleton format leaves
room for authored detail.

**L3. How deep the ecosystem simulation goes.**
a) Rules only: roles decide placement and behaviour, populations recover by rule.
b) A running population simulation (predators, prey, spread of plants) near players.
c) A full simulation everywhere.
Recommended: a. It is deterministic, cheap, and works in multiplayer. b could be added
for small areas later; c conflicts with "nothing exists until seen".

**L4. Where life came from (lore).**
a) Stocked by the builders from origin worlds, plus engineered and adapted lineages.
b) All engineered. c) Native life the ring grew itself.
Recommended: a. It explains families of related species, gives each ring distinct
groups, and supports "built by someone".

**L5. How much life is in the step 3 prototype.**
a) None: terrain and sky only. b) Trees and ground cover as scale markers. c) Trees and
one simple creature.
Recommended: b. Trees are the scale cue the prototype is testing; creatures come after.
