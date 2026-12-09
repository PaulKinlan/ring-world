---
id: worldgen-caves
title: "Deterministic 3D natural caves, sinkholes, undercroft vaults, and starwells"
milestone: M3
wave: 16
package: packages/worldgen
owns:
  - packages/worldgen/src/caves/**
  - packages/worldgen/golden/1-dev/caves.json
depends_on: [m2-digging-volume, worldgen-terrain, worldgen-notable-features]
critical_path: false
size: M
design:
  - 01-physics-and-scale.md
  - 03-procedural-generation.md
  - 10-digging-and-building.md
  - 16-caves-and-underground.md
---

## Goal

Implement the deterministic, storage-free 3D subterranean cave generator (`packages/worldgen/src/caves/**`) feeding `m2-digging-volume` (plan `2026-12-09-future-milestones.md` Wave M3-D, decision `2026-12-08-caves`). Between the terrain surface and the indestructible ring foundation (`foundationHeightAt`), the generator carves seamless winding tunnels, province-themed caverns, parent-owned sinkhole entrances, builders' undercroft conduits resting on the foundation shell, and rare foundation starwells—strictly opt-in behind `?flags=natural-caves` (`enableCaves: true` option on volume sampling) so existing M2 terrain/digging goldens and default chunks remain 100% unchanged until switched on.

## Consumes

- From `@arcward/core` (existing, zero changes): `MaterialId`, `RingPos`, `RingSpec`, `TILE_BASE_M`, `floorMod`.
- From `@arcward/detmath` (existing): `clamp`, `dsqrt`, `smoothstep` (strict determinism ban on `Math.sin`/`Math.cos`/`Math.pow`; `Math.abs` is exact IEEE 754 and permitted in Layer 1–4).
- From `@arcward/noise` (existing): `fbm2` (2D modulation) plus a lightweight internal periodic 3D value/gradient noise helper built directly on `@arcward/rng`'s `hash3` + `toUnit` (wrapping cleanly across `ctx.circumferenceM`).
- From `@arcward/rng` (existing): `deriveSeed`, `hash2`, `hash3`, `seed32`, `toUnit`.
- From `@arcward/worldgen` (existing):
  - `RingContext`, `createProvinceBlend`, `sampleProvinceInto` (`packages/worldgen/src/context/ring-context.ts`)
  - `foundationHeightAt`, `FOUNDATION_SHELL_MARGIN_M`, `SURFACE_SKIN_DEPTH_M` (`packages/worldgen/src/volume/foundation.ts`)
  - `VOLUME_BAND_M`, `VolumeChunkKey`, `VolumeSample`, `normaliseSU` (`packages/worldgen/src/volume/types.ts`)
  - `heightAt` (`packages/worldgen/src/terrain/layers.ts`)
- From `@arcward/perfkit` (existing devDep): `measureBudget`.

## Produces

- Exported from `packages/worldgen/src/caves/index.ts` and additively re-exported from `packages/worldgen/src/index.ts`:
  - `NATURAL_CAVES_FLAG = 'natural-caves'`
  - `CaveKind = 'none' | 'tunnel' | 'cavern' | 'sinkhole' | 'undercroft' | 'starwell'`
  - `CaveTheme = 'root-hall' | 'ember-tube' | 'ice-hollow' | 'sea-cave' | 'slot-cave' | 'undercroft'`
  - `CaveSample`:
    - `carveM: number` (positive distance into carved cave void in metres, `0` when solid rock; composes with baseline terrain SDF via `Math.min(baseDensityM, -carveM)` while preserving `VOLUME_BAND_M` clamping)
    - `kind: CaveKind`
    - `theme: CaveTheme`
    - `skylightFactor: number` (`[0, 1]` sky-opening openness for sinkholes/mouths)
    - `flooded: boolean` (`true` when `h < ctx.waterLevelM` inside a carved passage)
  - `createCaveSample(): CaveSample`
  - `caveSampleInto(ctx: RingContext, ts0: number, s: number, u: number, h: number, surfaceH: number, foundationH: number, out: CaveSample): CaveSample`
  - `caveEntrancesNear(ctx: RingContext, centre: RingPos, radiusM: number): readonly CaveEntrance[]` (deterministic parent-owned sinkholes, cave mouths, and rare starwells over the sector lattice so far terrain/atlas/markers agree with close-up 3D openings without scanning every chunk).
  - `applyCavesToDensity(baseDensityM: number, cave: CaveSample): number` (pure smooth-subtract SDF helper guaranteeing the foundation shell `h <= foundationH + FOUNDATION_SHELL_MARGIN_M` is NEVER breached, except at a sealed transparent starwell viewport datum).

## Geometric & Determinism Rules (`16-caves-and-underground.md`)

1. **Foundation inviolability:** No tunnel, cavern, or sinkhole ever breaches `foundationHeightAt(ctx, ts0, s, u) + FOUNDATION_SHELL_MARGIN_M`. Every cave SDF smoothly tapers to `0` over the bottom `6 m` above the foundation (except structured undercroft corridors whose flat floor sits directly at `foundationH + FOUNDATION_SHELL_MARGIN_M`, never below).
2. **Surface preservation:** Unless inside an explicit `caveEntrancesNear` sinkhole/mouth cylinder, cave carving smoothly tapers to `0` within `8 m` below `surfaceH` so far heightfield terrain and close-up volume never disagree or spawn accidental micro-pinholes.
3. **Two noise generators (`16`):**
   - **Winding tunnels:** Intersection of two orthogonal 3D noise isosurfaces (`|n1(p)|` and `|n2(p)|` both near `0` -> ridge-tube SDF of radius `2.5–6 m`).
   - **Caverns:** Low-frequency 3D noise crossing a province-tuned threshold (`15–45 m` chambers) only where rock cover `surfaceH - foundationH >= 40 m`.
4. **Undercroft & Starwells:** Regular builder-grid orthogonal conduits (`6 m` wide × `5 m` high) seated on the foundation datum, plus rare (`~1 per 250 km^2` dry land) circular starwell observation shafts (`12–24 m` radius) revealing the foundation window without allowing players to fall through the ring floor.
5. **Great-ring `s = 0` seam invariance:** All 3D noise coordinates use exact modular `s` wrapping (`normaliseSU`) so tunnels crossing `ts0 = tilesAround0 - 1 -> 0` at `9.6e11 m` have zero seam offset or normal discontinuity.

## Steps

1. Write unit & determinism tests first (`packages/worldgen/src/caves/caves.test.ts` and `golden.test.ts`):
   - Foundation inviolability across 5,000 random points on all 5 ring classes (`h <= foundationH + FOUNDATION_SHELL_MARGIN_M` never produces negative/open density below the floor).
   - Surface integrity: outside explicit `caveEntrancesNear` radii, `carveM === 0` for `h >= surfaceH - 4 m`.
   - Seamless `s = 0` great-ring wrap (`< 1e-6 m` density difference across the seam).
   - Non-finite coordinate guards and deterministic `golden/1-dev/caves.json` fingerprints.
   - CPU budget via `measureBudget` (`@arcward/perfkit`): `caveSampleInto` `< 1.5 us/sample` real (`15 us` CI 10x cap); `18^3` padded chunk (`5,832` voxels with early column-cover skip) `< 2.5 ms` real (`25 ms` CI 10x cap).
2. Implement `packages/worldgen/src/caves/{types,entrances,sdf,index}.ts` using `@arcward/detmath` only and commit `packages/worldgen/golden/1-dev/caves.json`.
3. Add additive re-exports in `packages/worldgen/src/index.ts` and verify full `@arcward/worldgen` Node + browser suites pass with zero changes to existing `volume` or `terrain` goldens.

## Definition of done

- `node tools/check/src/cli.ts` passes (`layers, imports, determinism, task files, wgsl`).
- `@arcward/worldgen` `typecheck`, `lint`, and Node + Chromium tests pass with committed `golden/1-dev/caves.json`.
- `caveSampleInto` `< 1.5 us/sample` and `18^3` chunk evaluation `< 2.5 ms` measured via `measureBudget` and logged in `docs/log/YYYY-MM-DD-worldgen-caves.md`.
- Pure Layer 4 library (zero default terrain/volume regression; integration into live `VolumeStore` chunk generation and cave lighting follows in `render-caves-lighting` behind `?flags=natural-caves`); zero `packages/core` or `pnpm-lock.yaml` edits.

## Out of scope

- Cave interior bounce/skylight shader lighting and torch/suit-lamp point lights (`render-caves-lighting`, Wave M3-D).
- Bioluminescent cavern glow & `CaveReverb` coupling (tracked separately in `#1111`).
- Underground flora/fauna species and survival light-resource mechanics (`worldgen-fauna` / M5 `sim-survival`).
