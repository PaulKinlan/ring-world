# 72 · Spore-Style Procedural Uniqueness, Ring-Native Micro-Ecologies & Signature World Experiences

Status: **Accepted architecture & Wave 40 specification** (decision
`docs/decisions/2026-12-13-wave-40-procedural-uniqueness-and-living-diversity.md`, approved by Paul Kinlan
on 2026-12-13; tracked in `#5671`–`#5678`).

## 1. Purpose, Problem Statement & Non-Negotiable Invariants

Arcward already generates an infinite universe of rings from compact seeds (`@arcward/ringspec`,
`docs/design/03-procedural-generation.md`), computes a ring-native `TreeOfLife` per seed
(`packages/worldgen/src/life/tree-of-life/`, `docs/design/12-living-world.md`), shades 19 colour-free
PBR terrain surfaces and 5 tintable fauna UV skins via Wave 39's Offline Nano Banana 3 PBR Asset Forge
(`docs/design/71-offline-nano-banana-pbr-asset-forge.md`), and renders vivid multi-province landscapes
(`docs/design/15-province-themes.md`).

Yet four systemic gaps still keep two distinct rings from feeling truly unforgettable and alive:

1. **Five static creature silhouettes:** `packages/worldgen/src/fauna/catalog.ts` generates rich
   species data (`limbCount`, `surface`, `activityCycle`, `gravityHeightScale`), but
   `packages/render/src/fauna/meshes.ts` draws every species using the same 5 fixed meshes
   (`grazer`, `glider`, `shoaler`, `burrower`, `construct`), differentiated only by scale and colour.
2. **Hand-authored flora & fixed province mixes:** `packages/content/src/life/plant-species/*.json`
   and `packages/content/src/province-styles/*.json` ship 12 static plant shapes and 6 static province
   recipes; two rings sharing a `redwold` or `banded-reach` province reuse the same tree silhouettes
   and terrain surface pairings instead of evolving with their ring's star, gravity, and strangeness.
3. **Earth-look micro-ecologies buried behind 15 URL flags:** Ambient living passes (`kelp-forest`,
   `reef-shoals`, `meadow-fireflies`, `meadow-butterflies`, `river-dragonflies`, `canyon-swifts`,
   `sky-flocks`, `thermal-eagles`) use hardcoded Earth-like colours/silhouettes and live behind
   separate off-by-default flags. Turning all of them on simultaneously would both violate the
   default-on flag ceiling (`MAX_DEFAULT_ON_FLAGS = 69` in
   `tools/check/src/ratchets/default-flags-ceiling.ts`) and turn serene vistas into cluttered particle
   noise.
4. **No regional "reason to keep going" on the horizon:** Players need subtle, atmospheric,
   non-HUD landmarks spaced kilometres apart that reward walking, gliding, and flying across provinces
   with genuinely distinct ecological and Builder discoveries (`docs/design/20-core-loop.md`,
   `docs/design/28-lore-and-discovery.md`) — never floating UI arrows or waypoint clutter.

Wave 40 closes all four gaps cleanly while upholding every Arcward architectural invariant:

| Invariant | Binding Wave 40 Requirement |
| --- | --- |
| **Zero `@arcward/core` churn** | All 8 Wave 40 tasks ship strictly outside `packages/core/**`. Every new genome, grammar, mutation, director, and experience contract lives in `@arcward/worldgen`, `@arcward/render`, `tools/surfaces`, and `apps/web`. |
| **Bit-exact CPU determinism** | All worldgen synthesis (`MorphologyGenome`, `FloraGrammar`, `RingProvinceMutation`, `WorldExperienceDeck`) uses exclusively `@arcward/detmath` + `@arcward/rng` (zero `Math.sin/cos/pow/atan2`, zero `Math.random`). Existing `ring-v1` heightfield and `sectorFeatures()` golden hashes remain unchanged. |
| **Zero cold-boot bloat** | Bare `/` initial HTML/JS adds `+0 B` and `+0` eager network requests (`tools/check/src/ratchets/bundle-budget.ts`). Modular fauna, frond cards, micro-ecology chunks, and horizon cues load lazily post-first-view. |
| **Zero default-on flag sprawl** | `MAX_DEFAULT_ON_FLAGS = 69` (`tools/check/src/ratchets/default-flags-ceiling.ts`) is strictly preserved. Micro-ecologies graduate into core via **one** persisted Options preference (`Life Density: Minimal / Serene / Rich`, default `Serene`), never 8–15 new default-on URL flags. |
| **Zero per-frame allocations & strict GPU budgets** | Every render pass and director (`ModularFaunaAtlas`, `MicroEcologySerenityDirector`, upgraded micro-ecology passes, `TreesPass`, `HorizonCuesPass`) executes warm `encode()` with `0` heap allocations and respects Apple Metal 3 frame budgets. |
| **Strict god-file & 600-LOC ratchets** | Every new non-test `.ts` file stays `<= 600` LOC (`tools/check/src/ratchets/max-loc.ts`). Pre-existing capped files in `tools/check/src/ratchets/god-files-allowlist.json` never exceed their frozen line caps. |
| **Original hard-SF IP hygiene** | Runtime `.ts`/`.wgsl`/`.css` files under `packages/` and `apps/` contain zero forbidden external IP terms (`tools/check/src/ip-hygiene.ts`). All generated frond relief plates carry `AGENTS.md` Rule 5 `prompt.json` + `SOURCE.md` provenance. |

---

## 2. Architecture Overview

```mermaid
flowchart TD
  RS["RingSpec<br/>(seed, star, gravityG, airDensity, strangeness)"] --> TOL["TreeOfLife<br/>(Biosphere, Lineages, Species)"]

  TOL --> P1A["Pillar 1A (#5671)<br/>MorphologyGenome<br/>worldgen/fauna/morphology-genome.ts"]
  P1A --> P1B["Pillar 1B (#5675)<br/>Modular Spline-Kit Assembler<br/>render/fauna/modular/* (48 B stride, 3 LODs)"]
  W39F["Wave 39 (#5648)<br/>Tintable BC5 KTX2 Fauna UV Skins"] -.-> P1B

  TOL --> P2A["Pillar 2A (#5673)<br/>FloraGrammar (5 Canopies) &<br/>RingProvinceMutation"]
  P2A --> P2B["Pillar 2B (#5677)<br/>Colour-Free Frond Cards +<br/>19-Surface Province Mutations"]
  W39S["Wave 39 (#5647)<br/>19-Surface Alien Terrain Library"] -.-> P2B

  OPT["Options Drawer<br/>Life Density: Minimal / Serene / Rich"] --> P3A["Pillar 3A (#5672)<br/>MicroEcologySerenityDirector<br/>(<= 2 active/vista, lazy chunk load)"]
  TOL --> P3B["Pillar 3B (#5676)<br/>8 Upgraded Ring-Native Micro-Ecologies<br/>(kelp, reef, fireflies, butterflies,<br/>dragonflies, swifts, flocks, eagles)"]
  P3A --> P3B

  TOL --> P4A["Pillar 4A (#5674)<br/>WorldExperienceDeck<br/>(3-5 rare sites, 2-12 km apart)"]
  LORE["RingHistory & SiteInscriptions<br/>worldgen/lore/*"] --> P4A
  P4A --> P4B["Pillar 4B (#5678)<br/>HorizonCuesPass (Diegetic Pull) +<br/>Field Guide Discovery Entries"]
  P3A -.-> P4B
```

---

## 3. Pillar 1 — Spore-Style Modular Creature Synthesis (`#5671`, `#5675`)

### 3.1 Deterministic `MorphologyGenome` (`packages/worldgen/src/fauna/morphology-genome.ts`, `#5671`)

Every `FaunaSpecies` emitted by `generateFaunaCatalog()` (`packages/worldgen/src/fauna/catalog.ts`)
gains an additive, deterministic `readonly morphology: MorphologyGenome` field derived strictly from
`(Biosphere, Lineage, Species, RingSpec)`:

- **Gravity scaling (`ring.gravityG`, `gravityHeightScale`):** Euler buckling scales stance, torso
  slenderness, and limb thickness (`(g / g_0)^(-1/3)`). Low-gravity (`0.3 g`) worlds produce graceful,
  long-legged striders and wide-span gliders; high-gravity (`1.5 g`) worlds produce low-slung,
  thick-limbed columnar grazers and armoured burrowers.
- **Aerodynamic coupling (`ring.gravityG / ring.atmosphere.density`):** Wing/sail span, chord
  aspect ratio, and dihedral angle respond directly to wing loading (`W / S ~ g / rho`): thin air
  yields sweeping high-aspect membrane sails or double-vane pinions; dense air favours stubby
  manoeuvrable feathered pinions and broad buoyant pectoral fins.
- **Star spectrum & circadian light (`ring.star`, `biosphere.duskResponse`, `activityCycle`):**
  Crepuscular/nocturnal clades and shadow-plate worlds (`duskResponse === 'sharp'`) boost eye scale,
  crest/antenna sensory arrays, and linear RGB dusk bioluminescent nodes (`biolumIntensity`,
  `biolumRgb`).
- **Ring strangeness (`biosphere.strangeness` `[0, 1]`):** Low strangeness (`<= 0.30`) keeps familiar
  vertebrate/avian silhouettes (2 eyes, bilateral limbs, subtle dorsal ridges); high strangeness
  (`>= 0.70`) unlocks multi-eye arrangements (`4 | 6`), radial/spiral crests, bifurcated tails,
  double-vane wings, dorsal sail-fins, and resonant carapace plates.

```ts
export type TailTipKind = 'whip' | 'fluke' | 'plume' | 'club' | 'bifurcated';
export type LegStance = 'columnar' | 'digitigrade' | 'sprawled' | 'fin' | 'hover-strut';
export type WingOrFinKind =
  | 'none'
  | 'feathered-pinion'
  | 'membrane-sail'
  | 'double-vane'
  | 'pectoral-foil'
  | 'ring-thruster';
export type SkullShape = 'beaked' | 'snouted' | 'domed' | 'crested' | 'sensor-pod';
export type HeadCrestKind = 'none' | 'frill' | 'antler' | 'horn-pair' | 'fin-ridge' | 'antenna-array';
export type DorsalOrnamentKind =
  | 'none'
  | 'spine-plates'
  | 'sail-fin'
  | 'shell-carapace'
  | 'plume-tufts'
  | 'sensor-mast';
export type FaunaPatternKind = 'dappled' | 'striped' | 'banded' | 'circuit' | 'spotted';

export interface MorphologyGenome {
  /** Deterministic 32-bit fingerprint keying compiled GPU mesh caches. */
  readonly genomeHash: number;
  readonly bodyPlan: FaunaBodyPlan;
  readonly spineProfile: {
    /** Five normalized segment fractions summing to 1.0 (head-neck, chest, waist, pelvis, tail). */
    readonly stationLengths: readonly [number, number, number, number, number];
    readonly dorsalArch: number;
    readonly chestDepth: number;
    readonly pelvisWidth: number;
    readonly tailRatio: number;
    readonly tailTipKind: TailTipKind;
    readonly ribSuperExp: number;
  };
  readonly limbTopology: {
    readonly limbPairs: 0 | 1 | 2 | 3 | 4;
    readonly legStance: LegStance;
    readonly upperRatio: number;
    readonly lowerRatio: number;
    readonly footSpread: number;
    readonly limbThickness: number;
  };
  readonly wingOrFin: {
    readonly kind: WingOrFinKind;
    readonly spanRatio: number;
    readonly aspectRatio: number;
    readonly sweepDeg: number;
    readonly dihedralDeg: number;
  };
  readonly headProfile: {
    readonly skullShape: SkullShape;
    readonly neckRatio: number;
    readonly headScale: number;
    readonly eyeSize: number;
    readonly eyeCount: 2 | 4 | 6;
    readonly crestKind: HeadCrestKind;
    readonly crestScale: number;
  };
  readonly dorsalOrnament: {
    readonly kind: DorsalOrnamentKind;
    readonly segmentCount: number;
    readonly ridgeHeight: number;
  };
  readonly surfaceMaterial: {
    readonly surface: FaunaSurface;
    readonly biolumIntensity: number;
    readonly biolumRgb: Rgb;
    readonly patternKind: FaunaPatternKind;
    readonly patternScale: number;
  };
}
```

### 3.2 Modular Parametric Spline-Kit Assembler (`packages/render/src/fauna/modular/`, `#5675`)

Instead of modifying the frozen `3,327`-LOC `packages/render/src/fauna/meshes.ts`, Pillar 1B builds a
clean modular parametric mesh pipeline in sibling modules (`<= 600` LOC each):

- `packages/render/src/fauna/modular/spline-kit.ts`: Shared welded Catmull-Rom tube loft, superellipse
  cross-sections, cambered airfoil generator, outward CW winding check (`frontFace: 'cw'`),
  area-weighted smooth normals with crease-angle splits, sky/joint baked per-vertex AO, and continuous
  body-space `(u, v)` unwrapping (`u` nose-to-tail, `v` ventral-to-dorsal) matching Wave 39 `#5648`
  BC5 KTX2 UV skins.
- `packages/render/src/fauna/modular/parts-body.ts`: Synthesizes torso, neck, tail, tail-tip
  (`whip`/`fluke`/`plume`/`club`/`bifurcated`), and dorsal ornaments (`spine-plates`, `sail-fin`,
  `shell-carapace`, `plume-tufts`, `sensor-mast`).
- `packages/render/src/fauna/modular/parts-limbs.ts`: Synthesizes `0..4` pairs of articulated limbs
  (`columnar`, `digitigrade`, `sprawled`, `fin`, `hover-strut`) grounded strictly to `minZ = 0` for
  terrestrial plans, plus wings/sails/foils/ring-thrusters. Assigns exact `partId` (`0..5`) animation
  zones so `packages/render/src/fauna/fauna.wgsl` procedural gait, wing flap, tail undulation, and
  construct hover run identically across every generated morphology.
- `packages/render/src/fauna/modular/parts-head.ts`: Synthesizes skulls (`beaked`, `snouted`, `domed`,
  `crested`, `sensor-pod`), `2/4/6` eyes (`FAUNA_MATERIAL_ID.eye`), crests/horns/antlers/antennae
  (`crest`/`horn`), and emissive bioluminescence nodes (`emissive`).
- `packages/render/src/fauna/modular/assemble.ts`: Emits exact **`FAUNA_VERTEX_FLOATS = 12`
  (`FAUNA_VERTEX_BYTES = 48`)** buffers across all 3 LODs (`LOD0: 900–2,600 tris`, `LOD1: 300–550 tris`,
  `LOD2: 110–190 tris`) in **`<= 1.2 ms` per species** (all 3 LODs combined).
- `packages/render/src/fauna/modular-atlas.ts`: Per-ring species-keyed GPU atlas (`ModularFaunaAtlas`,
  up to `MAX_FAUNA_SPECIES_SLOTS = 32` resident species keyed by `(speciesId, genomeHash)`), lazily
  compiled when a ring's `FaunaRenderBatch` arrives, binding seamlessly to Wave 39 `#5648`'s `@group(3)`
  tintable UV skin array (`bodyPlan -> skinLayer`) with `0` per-frame CPU allocations in `encode()`.
  Falls back silently to the 5 legacy plans when `morphology` is omitted or `?flags=no-modular-fauna`
  is active.

---

## 4. Pillar 2 — Procedural Alien Flora & Ring-Seeded Province Mutations (`#5673`, `#5677`)

### 4.1 Per-Ring Procedural Flora Grammars (`packages/worldgen/src/life/`, `#5673`)

`packages/worldgen/src/life/tree-of-life/flora-grammar.ts` extends every flora lineage/species with a
deterministic `FloraGrammar` coupled to `Biosphere`, `gravityHeightScale(ring.gravityG)`, `strangeness`,
and stellar irradiance (`ring.star.starClass`, `ring.star.colorRGB`):

- **Star-spectrum photosynthetic pigments:**
  - `yellow` (G-class): lush emerald/olive/gold chlorophyll baselines (modulated by strangeness).
  - `orange` (K-class): warm crimson, vermilion, burnt-ochre, and russet foliage absorbing blue-green.
  - `red` (M-class): deep plum, burgundy, indigo, and dark-bronze broad absorbers maximizing red/NIR capture.
  - `white` (A/F-class): reflective silver-sage, pale teal, turquoise, and opalescent blue-green canopies.
  - `binary`: dual-band complementary canopy accents (`leafA` vs `leafB` spanning two absorption peaks).
- **Five ring-native alien canopy archetypes (`AlienCanopyArchetype`):**

| Archetype | Trunk & Branch Grammar | Ecological Niche | Default Frond Card (`Design 71 §3.3`) |
| --- | --- | --- | --- |
| `ribbed-dome` | Buttressed fluted trunk splitting into arched ribs framing a broad layered canopy dome | High-biomass forests (`redwold`, `bloom-downs`, moderate gravity) | `crimson-dome-frond` |
| `spiral-spire` | Helically twisted trunk (`trunkTwistRadPerM`) with golden-angle (`137.5°`) ascending whorls tapering to a vertical spire | Alpine/wind-swept ridges & `needle-sea` uplands | `orchid-spire-petal` |
| `lantern-bough` | Crooked cantilevered boughs with pendant fruiting pods carrying dusk bioluminescent tips | Twilight/shadow-plate valleys & high-strangeness groves | `mirror-willow-ribbon` |
| `terraced-fungal-shelf` | Stout pillar stem ringed by stacked cantilevered bracket shelves spiraling upward | Damp basins, high-gravity rings (`> 1.2 g`), shaded cliffs | `crimson-dome-frond` |
| `crystal-reed-cluster` | Multi-stemmed bundled slender columns forking at crisp geometric angles into terminal fan tufts | Littoral shelves, `stillwater-pans` margins, low-gravity rings | `turquoise-frond-fan` |

`packages/worldgen/src/life/shapes/alien-canopies.ts` (`<= 600` LOC) synthesizes deterministic LOD0
(`<= 1,400` tris) and LOD1 (`<= 320` tris) `TreeMesh` geometry (exact 32-byte `position + normal +
attrs` layout + subterranean root skirt, `<= 12 ms` per variant) dispatched cleanly via `grow.ts`
(staying `<= 898` LOC).

### 4.2 Continuous Ring-Seeded Province Mutations (`#5673`, `#5677`)

`packages/worldgen/src/context/province-mutations.ts` derives a deterministic `RingProvinceMutation`
table for every province style on the ring, scaled smoothly by `biosphere.strangeness` so familiar rings
remain recognisably grounded while alien rings remix the full 19-surface Wave 39 PBR library (`0..18`):

- **19-surface layer remapping:** Deterministically swaps flat-cover, slope/talus, cliff-bedrock, and
  wet-margin slots across the 13 terrestrial + 6 Nano Banana 3 alien surfaces (`builder-alloy-plate`,
  `xenomoss-lattice`, `columnar-basalt`, `monolith-relief`, `chitin-strata`, `alien-bark-plated`).
- **Continuous geological & atmospheric parameters:** Perturbs `strataStepM`, `strataStrength`,
  `strataColorA/B`, `wetnessBias`, `roughnessOffset`, `tileScaleMul`, `fogHueShift`, `paletteOffsets`,
  and far-forest `canopyColorA/B` (synced to the ring's star-spectrum `FloraGrammar`) without changing
  base terrain elevation (`ring-v1` heightfield golden hashes stay 100% identical!).

### 4.3 Colour-Free Nano Banana 3 Frond Alpha-Relief Cards (`#5677`)

Completing Design 71 §3.3 (`docs/design/71-offline-nano-banana-pbr-asset-forge.md`),
`tools/surfaces/flora-fronds.ts` packs the 4 colour-free frond relief sets (`crimson-dome-frond`,
`orchid-spire-petal`, `turquoise-frond-fan`, `mirror-willow-ribbon`) into `assets/flora/fronds/`:

- Each set: `512x512` `BC5 KTX2` (`normal.ktx2` + `at.ktx2` where `R = SDF/alpha cutout`, `G = backlit
  subsurface transmission thickness`, ZLIB, 10 mips) + `256x256` RGB8 PNG fallbacks + Rule 5
  `prompt.json` & `SOURCE.md` (`<= 1.20 MB` combined across all 4 sets, lazy-loaded post-first-view,
  `+0 B` cold boot).
- `packages/render/src/trees/frond-cards.ts` (`<= 600` LOC) binds two 4-layer `texture_2d_array<f32>`
  resources initialized to `1x1` neutral placeholders on frame 0.
- `packages/render/src/trees/trees.wgsl`: Close-range Band 0 (LOD0) leaf clusters sample frond vein
  normals, alpha cutouts, and backlit transmission tinted by `SpeciesColor.leafA/leafB/autumn` +
  `seasonTurnTint`. Distant Band 1 (LOD1) and impostor draws retain the discard-free `fsOpaque` early-Z
  path (`0` frond taps, `0.00 ms` distant overhead).

---

## 5. Pillar 3 — Upgraded Ring-Native Micro-Ecologies & Serenity Director (`#5672`, `#5676`)

### 5.1 Core Integration via `Life Density` Options (Zero URL Flag Sprawl, `#5672`)

Rather than promoting 8–15 individual micro-ecology flags to default-on (which would breach
`MAX_DEFAULT_ON_FLAGS = 69` and degrade visual calm), Pillar 3 graduates ambient micro-ecologies into
core through **one** user-facing preference in `apps/web/src/options-drawer/life-density.ts`:

| `LifeDensityMode` | Max Active Micro-Ecologies / Vista | Instance Density Scalar | Cold-Boot JS Delta | Intended Experience |
| --- | --- | --- | --- | --- |
| `'minimal'` | `0` | `0.00` | `+0 B` | Pure landscape + primary fauna/trees; `0.00 ms` micro-ecology GPU; ideal for quiet contemplation or low-power laptops. |
| `'serene'` **(default)** | **`<= 2`** | `0.75` | `+0 B` | Calm, curated ring-native micro-ecosystems emerging naturally in matching habitats without visual clutter. |
| `'rich'` | `<= 3` | `1.00` | `+0 B` | Heightened ecological abundance while still enforcing strict visual serenity and bounded GPU cost. |

- Persisted inside `arcward.options.v1` under `World & Visuals` -> **Life Density** segmented control
  (`Minimal | Serene | Rich`), forwarded cleanly via `apps/web/src/skeleton/wire.ts` to the render
  worker.
- Legacy `?flags=<pass>` and `?flags=no-<pass>` URL overrides remain supported for debugging and
  workbenches (explicit `+flag` pins a pass eligible; explicit `no-<flag>` hard-mutes it).
- Low-quality auto-start (`low-start.ts`) caps effective mode to `'minimal'` on first frame so
  low-end devices never pay extra shader compiles or GPU time.

### 5.2 `MicroEcologySerenityDirector` (`packages/render/src/frame/micro-ecology-director.ts`, `#5672`)

Runs once per frame inside `Renderer` (`0` heap allocations, `<= 0.03 ms` CPU) over the 8 managed
micro-ecology slots:

1. **Habitat & time-of-day suitability scoring (`[0, 1]`):** Evaluates camera altitude AGL, terrain
   slope/relief, water proximity/bathymetry, biome cover, ring `condition` (`wrecked` / airless -> `0`),
   O'Neill Option B glass-window strip check (`0` on window strips), and circadian curve (coupled to
   `sunDirZ` & `biosphere.duskResponse`).
2. **Hysteresis & top-`K` serenity cap:** Applies `>= 4.0 s` minimum dwell and `+0.08` takeover margin
   before swapping slots, keeping at most `K` (`0 / 2 / 3`) active micro-ecologies simultaneously.
3. **Smooth exponential cross-fade:** Drives per-slot `gain` `[0, 1]` (`tau = 0.6 s`, full transition
   `~1.8 s`), calling optional `pass.setSerenityGain?.(gain, densityScale)` before `encode()`. Any
   slot with `gain <= 0.005` executes its exact `0`-draw early skip (`0.00 ms` GPU).
4. **On-demand lazy pass loading:** Uses `packages/render/src/frame/passes-lazy.ts` so dormant
   micro-ecology pass chunks are dynamically imported post-first-view ONLY when a slot first exceeds
   activation threshold (`> 0.15`) and never during initial bare `/` boot.

### 5.3 Upgrading the 8 Micro-Ecologies to Ring-Native Ecosystems (`#5676`)

Shared pure module `packages/render/src/micro-ecology/ring-native-profile.ts` (`<= 600` LOC) computes a
per-ring `RingMicroEcologyProfile` once on `setRing(ring)` from `(RingSpec, TreeOfLife)` (`0` per-frame
allocations) and feeds all 8 passes — replacing hardcoded Earth colours/silhouettes with ring-native
alien biology (coordinated with restoration of `kelp-forest` and `reef-shoals` from `#5374`):

| Pass Folder | Pass Order | Max Cap | HDR Cap | Ring-Native Transformation (`TreeOfLife` + Physics) |
| --- | --- | --- | --- | --- |
| `kelp-forest` | `282` (`water + 2`) | `96` clusters | `2.40` | Submarine ribbon/spiral fronds inheriting aquatic flora palette, dusk bioluminescent bladder nodes, and gravity/current sway stiffness. |
| `reef-shoals` | `285` (`water + 5`) | `128` inst | `1.35` | Sea-lineage shoalers inheriting aquatic clade hues, crescent/tri-lobe fin morphs, and star-tinted caustics glint. |
| `sky-flocks` | `238` (`trees + 18`) | tiered | `2.20` | High-altitude air-lineage murmuration ribbons with `gravityG / airDensity`-scaled wingbeat cadence and ring plumage tints. |
| `meadow-fireflies` | `308` (`atmo + 8`) | `192` inst | `2.40` | Dusk spore-lanterns & bioluminescent pollinators using biosphere glow hue and `duskResponse` flash timing (sharp bursts under shadow plates). |
| `canyon-swifts` | `376` (`clouds + 66`) | `144` inst | `0.45` | Wall/air-lineage swept cliff-draft darts inheriting cliff-clade coloration and gravity-coupled banking turns. |
| `meadow-butterflies` | `383` (`clouds + 73`) | `144` inst | `0.55` | Gossamer/chitin wing-gliders inheriting flora/pollinator palette, twin/split-wing morphs at high strangeness, and air-density flutter rate. |
| `river-dragonflies` | `386` (`clouds + 76`) | `144` inst | `0.55` | Twin-vane littoral skimmers inheriting water-margin palette and iridescent star-shifted carapace glints. |
| `thermal-eagles` | `389` (`clouds + 79`) | `96` inst | `0.46` | Wide-span ring-native thermal soarers whose wingspan, soar altitude, and circle radius scale with `gravityG / atmosphere.density`. |

---

## 6. Pillar 4 — Signature World Experiences & Diegetic Horizon Pull (`#5674`, `#5678`)

### 6.1 Deterministic `WorldExperienceDeck` (`packages/worldgen/src/features/experiences/`, `#5674`)

`generateWorldExperienceDeck(ctx: RingContext, anchorPos?: RingPos, opts?: ExperienceDeckOptions)`
deterministically rolls **`3–5` rare regional Signature World Experiences** spaced **`2,000–12,000 m`**
apart across distinct provinces around any landing/regional anchor, grounded strictly to terrain and
guaranteed outside O'Neill Option B glass strips:

| `WorldExperienceKind` | Regional Story & Ecological/Builder Hook | Diegetic Horizon Pull Cue (`cueRangeM`) | Discovery Reward |
| --- | --- | --- | --- |
| `monolith-sanctuary` | Resonant Builder monolith plaza matching `RingHistory.styleFamily` (`monolith`/`lattice`/`terraced`/`radial`) + 3-concept `SiteInscription` | Faint pale culture-tinted vertical atmospheric light shaft (`350 m – 12 km`) + subtle low-frequency spatial harmonic drone (`< 1.2 km`) | Field Guide Builder history entry + decoded glyph concepts + shareable `/r/` address |
| `biolum-bloom-valley` | Sheltered glade of synchronized dusk-blooming `TreeOfLife` flora & pollinators | Subtle rising twilight canopy mist glow (`sunElevDeg < 10°`, `300 m – 9 km`) | Field Guide biosphere bloom record + twilight window note |
| `tidal-mirror-basin` | Still reflective salt pan / shallow shelf revealing flush sunken Builder conduit geometry beneath mirror water reflecting the arch | Gentle low-altitude horizon specular shimmer veil catching archlight (`400 m – 10 km`) | Field Guide hydrology & foundation stonework entry |
| `geothermal-updraft-spire` | High-relief spire venting a persistent vertical thermal column (`6–14 m/s` updraft) for natural gliding & soaring launch | Rising mineral vapour column + high-altitude circling thermal soarers (`350 m – 14 km`) | Field Guide thermal launch landmark + soaring physics note |
| `migration-corridor` | Sweeping `3–8 km` cross-province seasonal corridor linking two distinct biomes with active herd/flock transit | Distant drifting silhouette ribbon moving along the corridor ridgeline (`500 m – 11 km`) | Field Guide seasonal migration record + peak season window |

### 6.2 Diegetic Horizon Pull & Field Guide Discovery (`#5678`)

- **`HorizonCuesPass` (`packages/render/src/horizon-cues/pass.ts`, order `PASS_ORDER.atmosphere + 14 = 314`):**
  Coalesces into `ctx.sharedColorPass`, `shader-f16` + `f32`, reversed-Z `depthCompare: 'greater-equal'`,
  `prefers-reduced-motion` freeze, strict `0`-draw skip when no regional site is in `[300 m, 14,000 m]`
  or `LifeDensityMode === 'minimal'`. All 5 cues fade out gracefully below `400 m` so the physical
  terrain, flora, monolith, and fauna speak for themselves on arrival.
- **Strictly zero HUD waypoint spam:** No floating 3D diamonds, no screen-edge compass arrows, no
  distance readouts overlaid on the sky (`minimal-hud.browser.test.ts` remains 100% clean).
- **Discovery & Field Guide bridge (`apps/web/src/experiences/` + `apps/web/src/field-guide/`):**
  Evaluates player proximity at `2 Hz` (`<= 0.05 ms` CPU). Crossing `discoveryRadiusM` (`120–350 m`)
  persists the discovery in `arcward.experiences.v1` (`<= 16 KB`) and emits `'arcward:world-experience'`
  consumed by `apps/web/src/field-guide/live-discoveries.ts` + `experience-entries.ts` — logging a
  naturalist Field Guide entry with its ring-consistent name, physical explanation, and shareable `/r/`
  URL.

---

## 7. Frozen God-File Ratchet Plan & Budgets

Every Wave 40 implementer MUST respect the existing `tools/check/src/ratchets/god-files-allowlist.json`
ceilings (measured on `origin/main`) by placing new logic into clean sibling modules (`<= 600` LOC):

| File | Current LOC | Frozen Cap | Headroom | Wave 40 Strategy |
| --- | --- | --- | --- | --- |
| `packages/worldgen/src/fauna/place.ts` | `683` | `683` | `0` | Untouched (`#5671` adds `morphology-genome.ts <= 600` LOC) |
| `packages/render/src/fauna/meshes.ts` | `3327` | `3327` | `0` | Untouched (`#5675` adds `modular/*` & `modular-atlas.ts <= 600` LOC each) |
| `packages/render/src/fauna/pass.ts` | `956` | `956` | `0` | Net `<= 0` LOC delta in `#5675` (extract/delegate into `modular-atlas.ts`) |
| `packages/render/src/frame/renderer.ts` | `1864` | `1867` | `3` | `<= +3` LOC hook delegating to `micro-ecology-director.ts` (`#5672`) |
| `apps/web/src/options-drawer/preferences.ts` | `1083` | `1091` | `8` | Delegate `LifeDensityMode` logic into `life-density.ts` (`#5672`) |
| `apps/web/src/options-drawer/boot.ts` | `1950` | `1951` | `1` | Net `<= 1` LOC hook calling `renderLifeDensityControl()` in `life-density.ts` (`#5672`) |
| `apps/web/src/skeleton/wire.ts` | `679` | `683` | `4` | `<= +4` LOC forwarding `lifeDensity` preference (`#5672`) |
| `packages/render/src/{meadow-butterflies,river-dragonflies,canyon-swifts,sky-flocks,thermal-eagles}/{pass,placement}.ts` | At caps (`621..827`) | Frozen | `0` | Share all `TreeOfLife` palette/kinematics math in `packages/render/src/micro-ecology/ring-native-profile.ts` (`#5676`) |
| `packages/worldgen/src/life/shapes/grow.ts` | `884` | `898` | `14` | Thin archetype dispatch into `alien-canopies.ts` (`#5673`) |
| `packages/render/src/trees/pass.ts` | `2772` | `2782` | `10` | Thin binding hook into `frond-cards.ts` (`#5677`) |
| `packages/worldgen/src/features/sector.ts` | `876` | `876` | `0` | Untouched (`#5674` adds `features/experiences/* <= 600` LOC each) |
| `apps/web/src/field-guide/{boot,entries}.ts` | `1735` / `876` | `1735` / `876` | `0` | Untouched (`#5678` wires via `live-discoveries.ts` [`422/600`] + `experience-entries.ts`) |

### Master Performance & Quality Budgets (Wave 40)

| Subsystem / Metric | Target Budget | Verification Gate |
| --- | --- | --- |
| Bare `/` cold-boot JS & eager requests | `+0 B` JS, `+0` requests | `pnpm check --strict` (`bundle-budget.ts`) |
| Default-on URL flag ceiling | `<= 69` (`0` new default-on flags) | `pnpm check --strict` (`default-flags-ceiling.ts`) |
| `MorphologyGenome` derivation (`#5671`) | `<= 0.05 ms` / species (`<= 1.0 ms` / ring) | `morphology-genome.test.ts` (`10x` test guard per Rule 9) |
| Modular fauna 3-LOD compile (`#5675`) | `<= 1.2 ms` / species, `48 B` vertex stride, `0` frame allocs, `<= +0.15 ms` Metal 3 GPU | `modular-atlas.test.ts`, `pnpm bench --gpu-check` |
| Alien canopy geometry (`#5673`) | `<= 12 ms` / variant (`<= 1,400` LOD0 / `<= 320` LOD1 tris) | `alien-canopies.test.ts` |
| Frond relief cards & rendering (`#5677`) | `<= 1.20 MB` lazy pack, `<= +0.25 ms` LOD0 Metal 3 GPU, `0.00 ms` LOD1/impostor | `flora-fronds.test.ts`, `frond-cards.test.ts`, `pnpm bench --gpu-check` |
| Serenity Director (`#5672`) | `<= 0.03 ms` CPU/frame, `0` allocs, hard `<= 2` active (`Serene`) | `micro-ecology-director.test.ts` |
| Upgraded micro-ecologies (`#5676`) | `<= 0.35 ms` combined Metal 3 GPU (`Serene`), `<= 0.50 ms` (`Rich`), `0.00 ms` (`Minimal`), `0` allocs | Per-pass tests + `pnpm bench --gpu-check` |
| `WorldExperienceDeck` roll (`#5674`) | `<= 2.0 ms` regional roll (`<= 0.1 ms` cached), `3–5` sites spaced `2–12 km` | `deck.test.ts` & `golden.test.ts` |
| Diegetic Horizon Pull (`#5678`) | `<= 0.12 ms` Metal 3 GPU (`0.00 ms` out of range/`Minimal`), `<= 0.05 ms` proximity CPU, `0` HUD waypoints | `horizon-cues/pass.test.ts`, `experiences.test.ts`, `minimal-hud.browser.test.ts` |

---

## 8. Wave 40 Sharded Execution Plan (8 Disjoint Parallel Tasks)

Pillars 1 and 3 launch immediately (**Batch 1**); Pillars 2 and 4 queue right behind (**Batch 2**, with
zero file overlap so Batch 2 worldgen tasks `#5673` and `#5674` can also run concurrently whenever
worker capacity is free):

| Batch | Pillar | Issue | Task ID | Size | Package | Depends on |
| --- | --- | --- | --- | --- | --- | --- |
| **1 (Immediate)** | 1A | `#5671` | `worldgen-fauna-morphology-genome` | M | `packages/worldgen` | `worldgen-fauna`, `worldgen-tree-of-life` |
| **1 (Mirror start)** | 1B | `#5675` | `render-fauna-modular-mesh-assembler` | L | `packages/render` | `#5671`, `render-fauna-meshes-v2` (coordinates with `#5648`) |
| **1 (Immediate)** | 3A | `#5672` | `render-micro-ecology-serenity-director` | M | `packages/render` (+ `apps/web`) | `render-fauna` |
| **1 (After 3A + restore)** | 3B | `#5676` | `render-ring-native-micro-ecologies` | L | `packages/render` | `#5672`, `worldgen-tree-of-life`, `kelp-forest`/`reef-shoals` restore (`#5374`) |
| **2 (Next)** | 2A | `#5673` | `worldgen-flora-and-province-mutations` | M | `packages/worldgen` | `worldgen-tree-of-life`, `worldgen-tree-shapes` |
| **2 (After 2A + `#5647`)** | 2B | `#5677` | `render-trees-procedural-canopies-and-fronds` | L | `packages/render` (+ `tools/surfaces`) | `#5673`, `render-trees`, `#5647` |
| **2 (Next)** | 4A | `#5674` | `worldgen-world-experience-deck` | M | `packages/worldgen` | `worldgen-notable-features`, `worldgen-lore`, `worldgen-tree-of-life` |
| **2 (After 4A + 3A)** | 4B | `#5678` | `web-horizon-pull-and-discovery-experiences` | M | `apps/web` (+ `packages/render`) | `#5674`, `#5672` |
