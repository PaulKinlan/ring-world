# 2026-12-13 — Wave 40 Design 72 & Parallel Task Sharding

- Agent: `[antigravity gemini-4-neon]`
- Branch: `antigravity/docs-design-72-wave-40-procedural-uniqueness`
- Scope: Docs-only architecture specification, accepted decision record, 8 strictly disjoint Wave 40 task specs, and 8 ready-to-claim GitHub issues (`#5671`–`#5678`).

## What was inspected on `origin/main`

Before authoring Design 72 and sharding Wave 40, we verified live source types, pass orders, vertex layouts, default-flag ceilings, IP-hygiene patterns, and frozen allowlist line caps directly against `origin/main` (`003c0c6b2`):

- **Fauna pipeline (`packages/worldgen/src/fauna/`, `packages/render/src/fauna/`):**
  - `FaunaSpecies` carries `bodyPlan`, `surface`, `limbCount`, `bodyLengthM`, `shoulderHeightM`, `cruiseSpeedMps`, `baseRgb`, `accentRgb`, `activityCycle`, `ecologySpeciesId`.
  - `FAUNA_VERTEX_FLOATS = 12` (`FAUNA_VERTEX_BYTES = 48`), `FAUNA_LOD_COUNT = 3` (`< 35 m`, `35–90 m`, `> 90 m`), `FAUNA_MATERIAL_ID` `0..7`, `partId` `0..5`.
  - Frozen god-file caps: `packages/worldgen/src/fauna/place.ts` (`683/683`), `packages/render/src/fauna/meshes.ts` (`3327/3327`), `packages/render/src/fauna/pass.ts` (`956/956`), `packages/render/src/fauna/batch.ts` (`618/618`).
- **Flora & province materials (`packages/worldgen/src/life/`, `packages/worldgen/src/context/`, `packages/render/src/trees/`, `packages/render/src/terrain/materials/`):**
  - 12 static plant species JSON files and 6 static province styles under `packages/content/src/`.
  - `TreeMesh` uses `TREE_VERTEX_STRIDE_BYTES = 32`; Band 0 (LOD0) and Band 1 (LOD1, bit 6 set in `bucket.ids.x`) cleanly split in `trees.wgsl` so distant draws stay discard-free.
  - Frozen caps: `packages/worldgen/src/life/shapes/grow.ts` (`884/898`), `packages/render/src/trees/pass.ts` (`2772/2782`), `packages/render/src/terrain/materials/library.ts` (`808/808`).
- **Micro-ecologies & Options (`packages/render/src/`, `apps/web/src/options-drawer/`, `tools/check/src/ratchets/`):**
  - `MAX_DEFAULT_ON_FLAGS = 69` (`tools/check/src/ratchets/default-flags-ceiling.ts`). Graduating micro-ecologies via a single persisted `Life Density` preference (`Minimal` / `Serene` [default] / `Rich`) adds `0` default-on URL flags.
  - Verified exact pass orders & caps: `kelp-forest` (`282`, `96` clusters, pending restore from `#5374`), `reef-shoals` (`285`, `128`, pending restore from `#5374`), `sky-flocks` (`238`), `meadow-fireflies` (`308`, `192`), `canyon-swifts` (`376`, `144`), `meadow-butterflies` (`383`, `144`), `river-dragonflies` (`386`, `144`), `thermal-eagles` (`389`, `96`).
  - Frozen caps: `renderer.ts` (`1864/1867`), `preferences.ts` (`1083/1091`), `boot.ts` (`1950/1951`), `wire.ts` (`679/683`), plus all 5 capped micro-ecology pass/placement files (`621..827` LOC).
- **Features, lore & Field Guide (`packages/worldgen/src/features/`, `packages/worldgen/src/lore/`, `apps/web/src/field-guide/`):**
  - All 3 worldgen barrels (`fauna/public.ts`, `life/tree-of-life/public.ts` & `context/public.ts`, `features/public.ts`) are already re-exported in `packages/worldgen/src/index.ts`, eliminating any shared `index.ts` merge conflicts across concurrent Wave 40 worldgen tasks.
  - `apps/web/src/field-guide/live-discoveries.ts` (`422/600` LOC) feeds `FIELD_GUIDE_LIVE_DISCOVERY_EVENTS` directly to `boot.ts` (`1735/1735` LOC) and `entries.ts` (`876/876` LOC), leaving both frozen files untouched.

## What was authored

1. `docs/design/72-spore-procedural-uniqueness-and-world-experiences.md` — Complete 4-pillar specification, schemas, god-file ratchet matrix, performance budgets, and sharded Wave 40 plan.
2. `docs/design/README.md` — Indexed Design 71 (Wave 39) and Design 72 (Wave 40).
3. `docs/decisions/2026-12-13-wave-40-procedural-uniqueness-and-living-diversity.md` — Accepted decision record (`Decided by: Paul Kinlan (2026-12-13)`).
4. Eight strictly disjoint Wave 40 task specs & matching GitHub issues (labelled `task`, `enhancement`, `size-M`/`size-L`, zero `needs-planning`):
   - `#5671` — `docs/tasks/worldgen-fauna-morphology-genome.md` (Pillar 1A, Batch 1 — Immediate)
   - `#5675` — `docs/tasks/render-fauna-modular-mesh-assembler.md` (Pillar 1B, Batch 1 — Parallel mirror start)
   - `#5672` — `docs/tasks/render-micro-ecology-serenity-director.md` (Pillar 3A, Batch 1 — Immediate)
   - `#5676` — `docs/tasks/render-ring-native-micro-ecologies.md` (Pillar 3B, Batch 1 — After `#5672` + `#5374` kelp/reef restore)
   - `#5673` — `docs/tasks/worldgen-flora-and-province-mutations.md` (Pillar 2A, Batch 2)
   - `#5677` — `docs/tasks/render-trees-procedural-canopies-and-fronds.md` (Pillar 2B, Batch 2)
   - `#5674` — `docs/tasks/worldgen-world-experience-deck.md` (Pillar 4A, Batch 2)
   - `#5678` — `docs/tasks/web-horizon-pull-and-discovery-experiences.md` (Pillar 4B, Batch 2)

## Verification

- Verified zero edits to `packages/core/**` or any code file (strictly docs-only PR).
- Verified zero local filesystem paths, secrets, or disallowed model tags across all modified/added files.
- Verified `pnpm check` passes cleanly (including task YAML front-matter validation, cycle check, decision header validation, and workspace guards).
