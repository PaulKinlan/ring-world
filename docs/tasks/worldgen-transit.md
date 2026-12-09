---
id: worldgen-transit
title: "Deterministic under-floor tube stations, rim terminals, and ring transit topology"
milestone: M4
wave: 17
package: packages/worldgen
owns:
  - packages/worldgen/src/transit/**
  - packages/worldgen/golden/1-dev/transit.json
depends_on:
  - core-contracts
  - rng
  - detmath
  - ringspec
  - worldgen-terrain
  - worldgen-notable-features
  - m2-digging-volume
critical_path: false
size: M
design:
  - 01-physics-and-scale.md
  - 03-procedural-generation.md
  - 10-digging-and-building.md
  - 13-fast-travel.md
  - 16-caves-and-underground.md
---

## Goal

Generate a coherent, ring-wide deterministic fast-travel transit topology (plan `2026-12-09-future-milestones.md` Wave M4-A, `docs/design/13-fast-travel.md`) inside `packages/worldgen/src/transit/**` behind `?flags=transit`. Surface station entrances, buried builders' undercroft hubs resting on the ring foundation datum (`foundationHeightAt`), and twin rim-wall long-haul terminals are placed purely from the ring's builder-layout lattice (`03`), linked by ring-wrapping tube routes with deterministic travel-distance, condition (`intact | weathered | broken`), and seam-safe shortest-path queries (`findTransitRoute`). Every player and every `/r/` link sees the exact same station network with zero storage and zero `packages/core` churn.

## Consumes

- From `@arcward/core` (existing, zero changes): `Condition`, `RingPos`, `RingSpec`, `TILE_BASE_M`, `deltaPosS`, `floorMod`.
- From `@arcward/detmath` (existing): `clamp`, `dsqrt`, `smoothstep` (no banned `Math.*` calls).
- From `@arcward/rng` (existing): `deriveSeed`, `hash2`, `seed32`, `toUnit`.
- From `@arcward/worldgen` (existing):
  - `RingContext`, `PROVINCE_U_CELLS`, `createProvinceBlend`, `sampleProvinceInto` (`packages/worldgen/src/context/ring-context.ts`)
  - `heightAt`, `evalRimHeight` (`packages/worldgen/src/terrain/layers.ts`)
  - `foundationHeightAt`, `FOUNDATION_SHELL_MARGIN_M` (`packages/worldgen/src/volume/foundation.ts`)
- From `@arcward/perfkit` (existing devDep): `measureBudget`.
- **Layer 4 note:** Stations emit deterministic `nameSeed: number` (`uint32`) so Layer 5/7 callers derive consistent ring-phonology station names via `@arcward/address`.

## Produces

- Exported from `packages/worldgen/src/transit/index.ts` and additively re-exported from `packages/worldgen/src/index.ts`:
  - `TRANSIT_FLAG = 'transit'`
  - `TransitStationKind = 'surface-hub' | 'buried-undercroft' | 'rim-terminal'`
  - `TransitSegmentState = 'intact' | 'degraded' | 'broken'` (fraction of broken segments scales deterministically with `ring.condition`: pristine `~0%`, weathered `~10%`, failing `~35%`, wrecked `~65%`)
  - `TransitStation`:
    - `id: string` (canonical stable lattice key, e.g. `st:<cellS>:<cellU>`)
    - `kind: TransitStationKind`, `nameSeed: number`
    - `surfacePos: RingPos` (dry standable surface entrance or rim ledge)
    - `vaultPos: RingPos` (exact undercroft chamber coordinate seated at `foundationHeightAt + FOUNDATION_SHELL_MARGIN_M` for buried/surface hubs, or rim crest `>= 12 * H` above datum for `'rim-terminal'`)
    - `lineIds: readonly number[]` (ring-wrapping spinward trunk lines + cross-ring feeder lines)
    - `accessibleFromSurface: boolean` (`false` for buried hubs players discover by digging or caves per `13-fast-travel.md`)
  - `TransitRoute`: ordered hops, total physical distance (`distanceM` via exact `deltaPosS` / `deltaU`), compressed ride duration (`compressedRideS`, `8–22 s` independent of ring scale so a `240,000,000 km` quarter-ring great-ring hop feels grand without taking days), and `brokenHops: number`.
  - `stationsNear(ctx: RingContext, centre: RingPos, radiusM: number): readonly TransitStation[]`
  - `stationById(ctx: RingContext, id: string): TransitStation | null`
  - `findTransitRoute(ctx: RingContext, fromId: string, toId: string, opts?: { allowBroken?: boolean }): TransitRoute | null`

## Physical & Scale Rules (`01-physics-and-scale.md` & `13-fast-travel.md`)

1. **Scale-invariant lattice spacing:** Station grid adapts purely from `ctx.spec.circumferenceM` (`2 * pi * ring.radiusM`) and `ring.widthM` (zero string branching on `ringClass`):
   - Small / Bishop rings (`ctx.spec.circumferenceM <= 5e7 m`): `8–24` stations around, `1–2` cross-ring lines.
   - Tuned / Orbital / Great rings: coarse builder-cell spacing (`~1` trunk hub per `1–4` builder cells along `s` plus twin rim-wall express lines along `u = ±(widthM / 2)` where rim walls stand at least `12 * H = 102 km / gravityG` above datum).
2. **Seam-safe wrapping:** Trunk line topology wraps seamlessly across `cellS = cellsAround - 1 -> 0` and uses shortest signed circumferential arc (`deltaPosS`).
3. **Dry standable surface entrances:** Every `'surface-hub'` probes local terrain to sit strictly above `ctx.waterLevelM` on standable slope (`<= 0.45`); submerged cells become `'buried-undercroft'` vaults safely beneath `foundationHeightAt` sea cover (`3–12 m`).

## Steps

1. Write unit & golden tests first (`packages/worldgen/src/transit/transit.test.ts` and `golden.test.ts`):
   - Determinism & `golden/1-dev/transit.json` across all 5 presets (`bishop`, `small`, `tuned`, `orbital`, `great`) plus open custom `ringClass` specs.
   - Ring-wrap routing across `s = 0` seam selects the shorter circumferential direction.
   - Condition scaling: pristine rings yield `0` broken segments; failing/wrecked rings yield deterministic broken hops that `findTransitRoute(..., { allowBroken: false })` routes around or reports unreachable.
   - Surface hubs are always dry & standable; buried vaults sit at `foundationHeightAt + FOUNDATION_SHELL_MARGIN_M`.
   - CPU budget via `measureBudget` (`@arcward/perfkit`): `stationsNear` `< 0.5 ms` real (`5 ms` CI 10x cap); `findTransitRoute` `< 1.0 ms` real (`10 ms` CI 10x cap).
2. Implement `packages/worldgen/src/transit/{types,lattice,route,index}.ts` using `@arcward/detmath` only and commit `packages/worldgen/golden/1-dev/transit.json`.
3. Add additive re-exports in `packages/worldgen/src/index.ts` and verify full `@arcward/worldgen` Node + browser suites.

## Definition of done

- `node tools/check/src/cli.ts` passes (`layers, imports, determinism, task files, wgsl`).
- `@arcward/worldgen` `typecheck`, `lint`, and Node + Chromium tests pass with committed `golden/1-dev/transit.json`.
- `stationsNear < 0.5 ms` and `findTransitRoute < 1.0 ms` verified via `measureBudget` and logged in `docs/log/YYYY-MM-DD-worldgen-transit.md`.
- Pure Layer 4 library (no visible UI/render change yet; awaits Paul's `D11` choice in `docs/questions/2026-12-09-fast-travel-experience.md` before building the compressed-ride camera in `sim-transit` / `render-transit-ride`); zero `packages/core` or `pnpm-lock.yaml` edits.

## Out of scope

- Compressed-ride camera & flicking shadow-square journey streaming (`sim-transit` + `render-transit-ride`, Wave M4-A, gated on Paul's `D11` answer).
- Station 3D ruin/terminal GLB models (`#186` `worldgen-model-sites` / `assets-model-ruin-kit`).
- Multiplayer region server hand-off on arrival (Wave M4-B).
