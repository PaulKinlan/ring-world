# 2026-12-14 — deterministic ring identities, stage 1 (#5980)

Author: [antigravity opus-5.5-high]. Issue #5980 (audit E02, size-L). This pull request is
**stage 1** (`Refs #5980`; the issue stays open). It adds a descriptive, deterministic, versioned
identity engine and pilots two contrasting families across four seeds each.

The GPU contact sheets, the blind reviewer grouping, and first frame, memory and visible-density
numbers need renders, so they are stage 2. See "What stage 2 needs".

## What was built: `packages/worldgen/src/identity/`

The root barrel gains one generated line.

- **`facts.ts`: `measureRingFacts(spec)`.**
  - **The lattice.** 24 × 7 points over the whole ring (all of `s`, 92% of the width), jittered
    from the seed domain `deriveSeed(seed, 'identity', 'v1', 'lattice')`. Each point records its
    water kind and depth, its ground height, and the dominant province style.
  - **Order-free aggregation.** `summariseSamples` uses counts and sorted percentiles, so any
    sampling order gives the same facts. A test checks forward, reversed and shuffled orders.
  - **Other facts:**
    - a dry landing near the arrival point: a fixed probe spiral of 8 directions, every 150 m to
      3 km, then every 1 km to 20 km;
    - history (event kinds, builder style, age);
    - the tree of life (plant, animal and drifter counts, pollinators, herbivores, plant height
      layers, strangeness, aquatic fraction, dusk response);
    - Builder ruins and stations in 8 seeded level-6 tiles, and how many stand within 30 m of
      sea or lake;
    - the light kind and star luminosity.
- **`score.ts`: `ringIdentityOf(spec)`.** Cached per ring key and generator.
  - **Weights** in [0, 1] for `drowned`, `silent`, `garden`, `fractured` and `twilight`, then a
    primary family, and a secondary when it is within 0.15.
  - **Cues** for the primary family. Each names its **source** (water, terrain, life, history,
    infrastructure or light) and its **channel** (`visual` or `structural` work with the sound
    off; `audio` does not). Weak cues (strength below 0.25) are dropped.
  - **Signature** for terrain, ecology and history.
  - `piloted` is true only for the piloted families. The rest are scored but experimental.
- **`types.ts`:** contracts and `RING_IDENTITY_VERSION = 1`, which is part of the seed domain and
  is bumped whenever the facts or the scoring change.

### Descriptive, not generative

The identity reads only what the generators already produce. It never writes terrain, life,
placement or history. So:

- released addresses, goldens and saves are untouched (a test checks that heights are unchanged
  after computing an identity);
- #5900 and #5923 are not affected;
- default boot pays nothing, because nothing reads identities yet.

Any future change to generated content (for example, nudging a generator toward its family) has
to be gated behind a flag and bump the identity version. Every cue below is descriptive.

## Inventory: what already differentiates rings

Probed for the generators `ring-v1`, `archipelago-v1`, `coral-atoll-v1`, `mangrove-deltas-v1`,
`terraced-garden-v1`, `cloud-forest-v1` and `redwood-calderas-v1`, across six names.

| What | Source | Varies with |
| --- | --- | --- |
| Water share, shallows, relief | the generator's terrain and water | the generator, strongly (archipelago 93–95% water at 63–104 m relief; cloud forest 4–6% water; coral atoll 81–85% water at 12–19 m relief) |
| Condition, history chain, builder style, age | `generateRingHistory` | the seed only |
| Species counts, pollinators, herbivores, plant height layers | `generateTreeOfLife` | the seed only (not the generator) |
| Dominant province styles | `sampleProvinceInto` | the seed (identical across the generators probed) |
| Builder ruin and station density | `modelSitesFor` | condition and generator profile |
| Light kind, star luminosity | `RingSpec` | the seed and the class |

So no single system tells a ring's story. The generator decides land and water, while the seed
decides life and history. The identity engine combines them. Garden needs land (life terms are
scaled by dry share), and Drowned needs a dry landing (its weight halves without one), so
contradictory combinations do not read as either family.

## Pilot: Drowned versus Garden

### Drowned (`archipelago-v1`)

| Seed | Weights (drowned / garden / runner-up) | Cues (source, channel, strength) | Signature |
| --- | --- | --- | --- |
| `amber-hollow` | 0.71 / 0.09 / fractured 0.65 | open water 95% (water, visual, 1); low islands, 80 m relief (terrain, visual, 0.6); water life 54% (life, audio, 0.54); dry landing within 1,050 m (terrain, structural, 0.3) | low, 95% water · redwold/banded-reach/bloom-downs, 36 plants, 2 animals, 6 drifters · failing, 4.39 billion years, radial builders, orbital-precession > sea-drainage > breach |
| `glass-veil` | 0.69 / 0.17 / twilight 0.65 | open water 94%; dry landing within 300 m (0.8); low islands, 104 m (0.48); water life 38% | low, 94% water · banded-reach/redwold/stillwater-pans, 34 plants, 12 animals · weathered, 2.47 billion years, terraced builders |
| `cold-meridian` | 0.71 / 0.13 | open water 93%; low islands, 63 m (0.69); water life 51%; dry landing within 1,350 m | low, 93% water · 42 plants, 4 animals · weathered, 3.88 billion years, lattice builders |
| `saltmarch` | 0.62 / 0.18 | open water 94%; water life 39%; dry landing within 1,200 m | low, 94% water · redwold/banded-reach/blue-shelf, 36 plants, 6 animals · weathered, 2.32 billion years, lattice builders |

### Garden (`cloud-forest-v1`, `terraced-garden-v1`, `redwood-calderas-v1`)

| Seed | Weights (garden / drowned) | Cues | Signature |
| --- | --- | --- | --- |
| `cloud-forest-v1` / `glass-veil` | 0.91 / 0.34 | 5 grazing or browsing species (life, visual, 1); 4 pollinators (life, visual, 1); 3 plant height layers on 95% dry land (life, visual, 0.95); rolling 201 m relief (terrain, visual, 0.75); unbroken history (history, structural, 0.7) | low, 5% water · banded-reach/redwold/stillwater-pans, 34 plants, 12 animals · weathered, 2.47 billion years, terraced builders |
| `terraced-garden-v1` / `verdant-reach` | 0.73 / 0.03 | 4 pollinators; terraced 329 m relief (0.93); 3 herbivores (0.75); unbroken history; 2 plant height layers | rolling, 10% water · redwold/stillwater-pans/blue-shelf, 26 plants, 18 animals · weathered, 3.23 billion years, monolith builders |
| `redwood-calderas-v1` / `mirelight` | 0.83 / 0.15 | 13 herbivores; 3 pollinators; 242 m relief; unbroken history; 2 plant height layers | low, 1% water · redwold/banded-reach/blue-shelf, 26 plants, 16 animals, 8 drifters · weathered, 2.41 billion years, radial builders |
| `cloud-forest-v1` / `willowmere` | 0.74 / 0.36 | 8 herbivores; pristine unbroken history (1); 192 m relief; 2 pollinators; 2 plant height layers | low, 6% water · 24 plants, 6 animals, 16 drifters · pristine, 1.04 billion years, radial builders |

Each pilot has **at least 3 cues from at least 3 independent sources**, at least one of them
visible with the sound off. Within each family, every pair of pilots differs in at least 2 of
terrain, ecology and history; a test checks every pair. Garden worlds differ in species mix, herd
size, relief, condition, age and builder style, not in tint.

### Non-pilot examples (experimental families)

These are scored, but not yet piloted.

- `ring-v1` / `amber-hollow` reads **silent**, with fractured close. Cues: 11 Builder ruins and
  stations in 8 regions, a failing ring, and only 2 animal species. That is the audit's "quiet
  ring where the machinery was louder than the wildlife".
- `ring-v1` / `ninefold` reads **fractured**. Cues: a hull breach in its history, a wrecked ring,
  and 770 m of relief.
- `ring-v1` / `glass-veil` reads **twilight**, with garden close. Cues: a star at 0.14 solar
  luminosity, and squares light.

## Acceptance, stage 1

- **Same input, same profile.** Independently built specs reproduce equal facts and identity,
  and another ring computed in between changes nothing.
- **Sampling-order invariance.** Forward, reversed and shuffled samples summarise identically.
  The lattice depends only on the spec.
- **Existing goldens stay valid.** Nothing in the generators changed, and heights are equal
  before and after computing an identity. The full worldgen suite runs in `pnpm check`.
- **Seam continuity.** For all eight pilots, ground height at `s = C − 0.25 m` meets
  `s = 0.25 m` within 5 m, at three `u` positions.
- **Safe arrival and a reachable discovery.** Every drowned pilot has dry ground within 1.5 km
  of the arrival point, and a hero landmark (which stands on dry, gentle ground) or a terrain
  feature within 4 km.
- **Variation within each family.** See above; tested pairwise.

## Measurements

| What | How | Result |
| --- | --- | --- |
| `measureRingFacts`, terrain caches warm | `measureBudget`, `cloud-forest-v1`/`glass-veil` | **1.1 ms** per ring (budget 50 ms; asserted under 500 ms) |
| First identity on a ring, cold terrain caches | probe wall-clock | 2–14 ms for the pilot generators; 280–405 ms for `ring-v1`, whose terrain caches fill on the first query (the game fills them anyway as soon as it renders) |
| Default boot | — | no cost: nothing reads identities yet |

## What stage 2 needs (GPU, a later pull request)

- **Contact sheets.** Unlabelled sheets for the eight pilots from comparable viewpoints (#5994 or
  pinned scenes), plus another sector for each seed. Ask a reviewer to group the worlds and
  describe the cues before showing the key, then record confusing pairs and refine the weights
  (bumping `RING_IDENTITY_VERSION`).
- **Matched-settings numbers.** First frame, memory and visible density, compared with and
  without any gated content change.
- **The other families.** Pilot Silent, Fractured and Twilight in the same way: four seeds each,
  at least 3 cues from at least 3 sources, and pairwise signature tests. Only then flip `piloted`.
- **Gated generative tendencies, if wanted.** For example, a Drowned ring placing ruins at the
  water's edge, behind a flag, with no change to default costs or released addresses.
