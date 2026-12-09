---
id: worldgen-fauna
title: "Procedural fauna lineages, body plans, and deterministic herd/flock tile placement"
milestone: M3
wave: 16
package: packages/worldgen
owns:
  - packages/worldgen/src/fauna/**
  - packages/worldgen/golden/1-dev/fauna.json
depends_on:
  - core-contracts
  - rng
  - detmath
  - ringspec
  - worldgen-terrain
  - worldgen-tree-of-life
  - worldgen-ecology-grid
critical_path: false
size: M
design:
  - 01-physics-and-scale.md
  - 03-procedural-generation.md
  - 08-performance-and-observability.md
  - 12-living-world.md
---

## Goal

Generate deterministic, ring-native procedural fauna lineages and tile-level herd/flock placements (plan `2026-12-09-future-milestones.md` Wave M3-B, accepted decisions `2026-12-08-life-native-to-the-ring`, `2026-12-08-creatures-procedural-first`, and `2026-12-08-seasons-and-migrations`) inside `packages/worldgen/src/fauna/**` behind `?flags=fauna`. Fauna descend from the same ring biosphere and strangeness dial as `worldgen-tree-of-life`, scale limb proportions and body mass cleanly to ring gravity (`0.3 g` to `1.5 g`), draw local density from `worldgen-ecology-grid`, and emit zero-allocation typed-array placement descriptors for downstream `sim-fauna` (local `< 400 m` non-combat steering) and `render-fauna` (instanced vertex-animated raw WebGPU passes).

## Consumes

- From `@arcward/core` (existing, zero changes): `Condition`, `RingPos`, `RingSpec`, `Seed`, `TILE_BASE_M`, `floorMod`.
- From `@arcward/detmath` (existing): `clamp`, `dcos`, `dpow`, `dsin`, `dsqrt`, `lerp`, `smoothstep` (strict determinism ban on host `Math.sin`/`Math.cos`/`Math.pow`/`Math.random`).
- From `@arcward/rng` (existing): `Pcg32`, `deriveSeed`, `hash2`, `seed32`, `toUnit`.
- From `@arcward/worldgen` (existing):
  - `RingContext`, `createProvinceBlend`, `sampleProvinceInto` (`packages/worldgen/src/context/ring-context.ts`)
  - `heightAt`, `materialAt` (`packages/worldgen/src/terrain/layers.ts`)
  - `generateTreeOfLife`, `Biosphere`, `gravityHeightScale` (`packages/worldgen/src/life/tree-of-life/index.ts`)
  - `EcologyGrid`, `sampleEcologyInto` (`packages/worldgen/src/ecology/index.ts`)
- From `@arcward/perfkit` (existing devDep): `measureBudget`.
- **Layer 4 note:** Carries deterministic `nameSeed: number` (`uint32`) per lineage/species so higher layers can render ring-consistent names via `@arcward/address` without a Layer 4 sibling import.

## Produces

- Exported from `packages/worldgen/src/fauna/index.ts` and additively re-exported from `packages/worldgen/src/index.ts`:
  - `FAUNA_FLAG = 'fauna'`
  - `FaunaBodyPlan = 'grazer' | 'glider' | 'shoaler' | 'burrower' | 'construct'` (where `'construct'` represents rare ancient builder maintenance constructs tied to `ring.condition`)
  - `FaunaSurface = 'fur' | 'scale' | 'chitin' | 'feather' | 'ceramic'`
  - `FaunaSpecies`:
    - `id: number`, `lineageId: number`, `nameSeed: number`
    - `bodyPlan: FaunaBodyPlan`, `surface: FaunaSurface`, `limbCount: 0 | 2 | 4 | 6 | 8`
    - `bodyLengthM: number`, `shoulderHeightM: number` (gravity-scaled via `(g / g_0)^(-1/3)` for fixed limb cross-section per `01-physics-and-scale.md` & `12-living-world.md`)
    - `cruiseSpeedMps: number`, `herdSize: readonly [number, number]`
    - `baseRgb: readonly [number, number, number]`, `accentRgb: readonly [number, number, number]` (grounded linear PBR albedos, `max <= 0.65`)
    - `activityCycle: 'diurnal' | 'crepuscular' | 'nocturnal' | 'continuous'`
  - `HerdTile`: compact struct-of-arrays (`Float64Array` / `Float32Array` / `Uint16Array` / `Uint8Array`) holding deterministic spawn anchors (`s`, `u`, `h`, `speciesId`, `count`, `headingRad`, `seed`) for one `512 m × 512 m` fauna cell, zero per-instance object allocations.
  - `generateFaunaCatalog(spec: RingSpec, opts?: { strangenessOverride?: number }): FaunaCatalog`
  - `placeFaunaCell(ctx: RingContext, catalog: FaunaCatalog, cellS: number, cellU: number, seasonPhase: number, ecology?: EcologyGrid): HerdTile`

## Steps

1. Write unit & golden tests first (`packages/worldgen/src/fauna/fauna.test.ts` and `golden.test.ts`):
   - Determinism & order independence across all 5 ring classes (`bishop`, `small`, `tuned`, `orbital`, `great`) and open custom `ringClass`/`starClass` ids (zero string branching).
   - Gravity scaling invariant: `0.3 g` yields taller/lighter proportions (`~1.5x` height factor) than `1.5 g` (`~0.87x`).
   - Terrain/water habitat invariant: `'grazer'` and `'burrower'` spawn strictly on dry standable terrain (`h >= ctx.waterLevelM`); `'shoaler'` spawns strictly in water (`h < ctx.waterLevelM`); `'glider'` spawns over dry or coastal airspace with `altAglM >= 15 m`.
   - Seam wrap invariance across `s = 0` on great rings (`9.6e11 m`) and non-finite `seasonPhase` guards.
   - CPU budget via `measureBudget` (`@arcward/perfkit`): `generateFaunaCatalog` `< 1.0 ms` real (`10 ms` CI 10x cap); `placeFaunaCell` `< 1.5 ms` real (`15 ms` CI 10x cap, matching M3 plan budget).
2. Implement `packages/worldgen/src/fauna/{types,catalog,place,index}.ts` using `@arcward/detmath` only and commit `packages/worldgen/golden/1-dev/fauna.json`.
3. Add additive re-exports in `packages/worldgen/src/index.ts` and verify full `@arcward/worldgen` Node + browser suites.

## Definition of done

- `node tools/check/src/cli.ts` passes (`layers, imports, determinism, task files, wgsl`).
- `@arcward/worldgen` `typecheck`, `lint`, and Node + Chromium tests pass with committed `golden/1-dev/fauna.json`.
- `generateFaunaCatalog < 1.0 ms` and `placeFaunaCell < 1.5 ms` verified via `measureBudget` and logged in `docs/log/YYYY-MM-DD-worldgen-fauna.md`.
- Pure Layer 4 library (no visible UI/render change yet, zero default world regression); zero `packages/core` or `pnpm-lock.yaml` edits.

## Out of scope

- Local `< 400 m` boid/curiosity/flee steering (`sim-fauna`, Wave M3-B).
- GPU-instanced procedural meshes & vertex-cycle shaders (`render-fauna`, Wave M3-B).
- Procedural bird/insect/herd AudioWorklet calls (`audio-fauna`, Wave M3-B).
