# 03. Procedural generation

## Principles

1. **Deterministic.** The same seed and position give the same result on every machine,
   for ever. Multiplayer and sharing depend on this.
2. **On demand.** Nothing is generated until someone looks at it or stands near it.
3. **One function, many resolutions.** `sample(ring, position, detail)` returns height,
   material and climate. Low detail is used for the arch in the sky and for distant
   land. High detail is used underfoot. High detail adds to low detail and never
   contradicts it.
4. **Seed plus changes.** The saved state of a world is its seed and a list of changes.

## Seeds form a tree

```
universe seed
  -> star system (position in the universe)
       -> ring spec (derived: see below)
            -> province (a large region with a theme)
                 -> chunk (a tile of terrain)
                      -> feature (a tree, a rock, a ruin)
```

Each level's seed is a hash of its parent's seed and its own coordinates. Any piece can
be generated without generating its neighbours or its parents' other children.

## A universe of rings

A ring is fully described by a `RingSpec`, generated from its star system seed:

| Field | Examples | What it changes |
| --- | --- | --- |
| Star class | Yellow, orange, red dwarf, white, binary | Light colour, sky colour, palette |
| Ring class | Great ring, orbital, small ring | Scale and what the sky looks like |
| Radius, width | From the tables in 01 | Arch shape, area |
| Gravity | 0.3 g to 1.5 g | Jump height, terrain steepness, tree shapes |
| Day mechanism | Shadow squares, orbital, artificial | See 02 |
| Day length | 4 hours to weeks | Rhythm, temperature swing |
| Ocean fraction | Desert ring to water ring | Coasts, climate |
| Atmosphere | Density, tint, haze | Visibility, sky colour |
| Age and condition | Pristine, weathered, failing, wrecked | Erosion, ruins, breaches |
| Population | Empty, remnants, inhabited | Settlements, creatures, how lonely it feels |
| Builder style | A family of shapes and materials | Structures, rim walls, layout logic |
| Life palette | Flora and fauna families | Colour and silhouette of living things |

Physics ties some of these together, which makes rings feel coherent. For a great ring
the radius follows the star: a dim red star needs a much smaller ring for the same
warmth, with redder light and slower spin.

## Variety inside one ring

A planet gets variety from latitude. A ring has none: every place gets the same
sunlight. Variety has to come from other sources, which is an opportunity.

1. **Builder layout (thousands of km and up).** The ring was designed. Oceans, mountain
   chains, great rivers and plains are placed with some intent: repeated motifs,
   symmetry about the centre line, seas of deliberate shape. Generated first, at the
   scale visible on the arch.
2. **Provinces (continent sized).** The ring is divided into irregular regions. Each
   gets a theme: its biome set, colour palette, plant and rock families, weather
   character and ruin style. Provinces are the main unit of "this place feels
   different" and the main unit for adding content later.
3. **Climate fields.** Temperature from altitude and day length; moisture from distance
   to water and prevailing wind; both blended across province borders.
4. **Distance from the rim.** Near the rim walls: colder, higher, mountains of spilled
   sediment, strange weather. A natural frontier.
5. **Local terrain (metres to km).** Ridged and eroded noise, river carving, cliffs,
   beaches, driven by the province theme.
6. **Damage and history.** Meteor punctures with the floor material pushed up into a
   mountain and the air draining out. Stalled or missing shadow plates. Drained seas.
   Regions where repair systems still work beside regions where they do not.
7. **Features.** Plants, rocks, ruins and structures placed by rules that read all of
   the above.

## What is deliberately left for later steps

- The actual noise functions and erosion method (step 3 will test candidates).
- The list of province themes and palettes (step 2, visual direction).
- Creatures and anything alive that moves.
- Caves and overhangs, and how deep the diggable soil is (see 10).
