# Wave 40: Spore-Style Procedural Uniqueness, Ring-Native Micro-Ecologies & Signature World Experiences

- Status: accepted
- Date: 2026-12-13
- Decided by: Paul Kinlan (2026-12-13)

## Context

Arcward's M1.5–M4 world stack already computes unique `RingSpec` physics, native `TreeOfLife`
lineages (`packages/worldgen/src/life/tree-of-life/`), 19 colour-free PBR terrain surfaces and 5
tintable fauna UV skins via Wave 39's Offline Nano Banana 3 PBR Asset Forge (`docs/design/71-offline-nano-banana-pbr-asset-forge.md`),
and procedural ring histories (`packages/worldgen/src/lore/`).

However, four structural limitations still flatten the experiential difference from one ring to the
next:

1. **Static 5-mesh fauna:** Every procedural creature renders with one of 5 static archetype meshes
   (`grazer`, `glider`, `shoaler`, `burrower`, `construct`) in `packages/render/src/fauna/meshes.ts`,
   differentiated mainly by scale and tint rather than true modular anatomy shaped by gravity, air
   density, starlight, and lineage.
2. **Static flora & province mixes:** Trees draw from 12 fixed content shapes and provinces draw from
   6 fixed surface sets instead of procedural ring-seeded canopy grammars, star-spectrum pigments,
   colour-free frond alpha-relief cards (Design 71 §3.3), and continuous ring-seeded province surface
   mutations.
3. **Earth-look micro-ecologies hidden behind URL flag sprawl:** Coastal, terrestrial, and aerial
   ambient passes (`kelp-forest`, `reef-shoals`, `meadow-fireflies`, `meadow-butterflies`,
   `river-dragonflies`, `canyon-swifts`, `sky-flocks`, `thermal-eagles`) look Earth-specific and sit
   behind separate opt-in flags. Flipping 8–15 separate flags default-on would violate the
   `MAX_DEFAULT_ON_FLAGS = 69` ratchet (`tools/check/src/ratchets/default-flags-ceiling.ts`) and
   clutter serene ring vistas.
4. **Missing diegetic horizon pull:** Exploration benefits from rare, memorable regional moments
   spaced kilometres apart — Builder monolith sanctuaries, dusk bioluminescent bloom valleys, tidal
   mirror basins, geothermal soaring spires, and seasonal migration corridors — signalled organically
   on the horizon rather than through noisy HUD waypoints.

## Decision

Paul Kinlan approved launching **Wave 40 under Design 72**
(`docs/design/72-spore-procedural-uniqueness-and-world-experiences.md`) across all four pillars,
sharded into 8 strictly disjoint parallel tasks (`#5671`–`#5678`), starting **Pillars 1 & 3
immediately** and queueing **Pillars 2 & 4** right behind:

1. **Pillar 1 — Spore-Style Modular Creature Synthesis (`#5671`, `#5675`):**
   - Derive a deterministic `MorphologyGenome` per species in `packages/worldgen/src/fauna/` from
     `TreeOfLife` plus ring physics (`gravityG`, `star`, `atmosphere.density`, `strangeness`).
   - Build a deterministic modular parametric spline-kit assembler in `packages/render/src/fauna/modular/`
     replacing the 5 static meshes while preserving `FAUNA_VERTEX_BYTES = 48`, 3 LODs, `partId`
     procedural gait/flap zones, Wave 39 `#5648` tintable Nano Banana 3 UV skins, `<= 1.2 ms`
     per-species compile, and `0` per-frame allocations.
2. **Pillar 2 — Procedural Alien Flora & Ring-Seeded Province Mutations (`#5673`, `#5677`):**
   - Synthesize per-ring procedural flora grammars (trunk twist, branching rules, 5 alien canopy
     archetypes: `ribbed-dome`, `spiral-spire`, `lantern-bough`, `terraced-fungal-shelf`,
     `crystal-reed-cluster`) + star-spectrum pigment palettes + Design 71 §3.3 colour-free Nano Banana
     3 frond alpha-relief cards (`<= 1.20 MB` lazy pack, discard-free LOD1/impostors preserved).
   - Derive continuous ring-seeded province mutations remixing the 19 PBR surfaces, strata, wetness,
     roughness, and fog hues without altering `ring-v1` terrain heightfields.
3. **Pillar 3 — Core-Integrated Ring-Native Micro-Ecologies & Serenity Director (`#5672`, `#5676`):**
   - Upgrade `kelp-forest`, `reef-shoals`, and the 6 terrestrial/air ambient passes into ring-native,
     `TreeOfLife`-driven alien micro-ecosystems inheriting ring palettes, silhouettes, dusk
     bioluminescence, and gravity/air-density kinematics.
   - Orchestrate them via a core **`MicroEcologySerenityDirector`** enforcing a hard `<= 2` active
     micro-ecologies per vista cap in default **`Serene`** mode with smooth habitat/distance/time-of-day
     fades, controlled by **one** clean Options setting (`Life Density: Minimal / Serene / Rich`,
     default `Serene`) instead of 15 separate URL flags (`MAX_DEFAULT_ON_FLAGS = 69` untouched).
4. **Pillar 4 — Signature World Experiences & Diegetic Horizon Pull (`#5674`, `#5678`):**
   - Add a deterministic `WorldExperienceDeck` rolling 3–5 rare regional experiences per ring spaced
     `2–12 km` apart across distinct provinces (`monolith-sanctuary`, `biolum-bloom-valley`,
     `tidal-mirror-basin`, `geothermal-updraft-spire`, `migration-corridor`), paired with subtle
     diegetic horizon-pull cues (`HorizonCuesPass`) and Field Guide discovery entries with zero HUD
     waypoint spam.

### Wave 40 Task Sharding (Strictly Disjoint `owns`, Zero `@arcward/core` Edits)

| Batch | Pillar | Issue | Task ID | Size | Package | Depends on |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 1A | `#5671` | `worldgen-fauna-morphology-genome` | M | `packages/worldgen` | `worldgen-fauna`, `worldgen-tree-of-life` |
| 1 | 1B | `#5675` | `render-fauna-modular-mesh-assembler` | L | `packages/render` | `#5671`, `render-fauna-meshes-v2` (local-mirror parallel start; coordinates with `#5648`) |
| 1 | 3A | `#5672` | `render-micro-ecology-serenity-director` | M | `packages/render` (+ `apps/web`) | `render-fauna` |
| 1 | 3B | `#5676` | `render-ring-native-micro-ecologies` | L | `packages/render` | `#5672`, `worldgen-tree-of-life`, `kelp-forest`/`reef-shoals` restore (`#5374`) |
| 2 | 2A | `#5673` | `worldgen-flora-and-province-mutations` | M | `packages/worldgen` | `worldgen-tree-of-life`, `worldgen-tree-shapes` |
| 2 | 2B | `#5677` | `render-trees-procedural-canopies-and-fronds` | L | `packages/render` (+ `tools/surfaces`) | `#5673`, `render-trees`, `#5647` |
| 2 | 4A | `#5674` | `worldgen-world-experience-deck` | M | `packages/worldgen` | `worldgen-notable-features`, `worldgen-lore`, `worldgen-tree-of-life` |
| 2 | 4B | `#5678` | `web-horizon-pull-and-discovery-experiences` | M | `apps/web` (+ `packages/render`) | `#5674`, `#5672` |

## Consequences

- **Every ring feels genuinely distinct at a glance:** Creatures, trees, ground palettes, micro-ecosystems,
  and regional horizon landmarks all co-evolve deterministically from one ring seed, star spectrum,
  gravity, air density, and strangeness.
- **Serenity & cold-boot discipline preserved:** Bare `/` adds `+0 B` eager JS, `MAX_DEFAULT_ON_FLAGS`
  remains at `<= 69`, `Serene` default caps ambient micro-ecologies to `<= 2` per vista (`<= 0.35 ms`
  Metal 3 GPU), and `Minimal` guarantees `0.00 ms` ambient cost.
- **Parallel safety & ratchet compliance:** Zero `@arcward/core` changes, zero shared `index.ts`
  collisions across the 3 worldgen tasks, and every new non-test file stays `<= 600` LOC so all
  frozen entries in `tools/check/src/ratchets/god-files-allowlist.json` remain strictly within cap.
- **Real-GPU verification required for visual passes:** `#5675`, `#5676`, `#5677`, and `#5678`
  include explicit Metal 3 benchmark & visual screenshot gates in their "Needs a real GPU" sections.
