# 2026-12-15 · water-house-site (`#6497`)

## Summary

Selected and pinned one reachable, dry, natural `'solo'` repair site (`sill-weir`, `class: 'small'`, `terrainVersion: 2`, fault `ls-8`) from `describeRingFaults(ctx)` for the M4 water-house fixture table, with 1 primary ridge-to-channel uphill approach, 2 verified alternate approaches, orthonormal footprint basis, deterministic rejection of unsuitable seeds/slopes/windows, reload and seam-wrap invariance, and an offline workbench.

Owned paths touched:
- `packages/worldgen/src/faults/water-house-types.ts`
- `packages/worldgen/src/faults/water-house.ts`
- `packages/worldgen/src/faults/water-house-scan.ts`
- `packages/worldgen/src/faults/water-house.test.ts`
- `packages/worldgen/workbench/water-house.ts`
- `docs/log/2026-12-15-water-house-site.md`

No existing golden worlds, save keys, bare startup paths, or cross-package barrels (`packages/core`, `packages/worldgen/src/index.ts`, `packages/worldgen/src/faults/index.ts`) were modified.

## Published Primary Fixture Table

| Field | Value |
| --- | --- |
| Ring | `sill-weir` |
| Class | `small` (`circumferenceM = 49,283,072 m`, `widthM = 476,522.46 m`) |
| Terrain Version | `2` |
| Scheme / Condition | `artificial` / `failing` (naturally rolled from `sill-weir`, zero `?light=` override required) |
| Fault ID | `ls-8` (`kind: 'light-segment'`, `segmentIndex: 8`, `scale: 'solo'`, `workNeeded: 15`, `access: 'rim'`, `radiusM: 18`) |
| Site Position (`RingPos`) | `ts0: 272725`, `s: 21.3333 m`, `u: -214,435.11 m`, `h: 681.130 m` |
| Sector (primary start) | `fon-bol` (`i: 66`, `j: -1`, `x: 22.745 km`, `y: -29.768 km`) |
| Footprint `tangentS` | `[0.996652, 0.000000, -0.081765]` |
| Footprint `tangentU` | `[-0.002768, 0.999427, -0.033740]` |
| Footprint `normal` | `[0.081718, 0.033854, 0.996080]` |
| Pad Metrics (`24 m x 24 m`) | `centerSlope: 0.089`, `maxPadSlope: 0.226`, `padReliefM: 3.89 m`, `minGroundH: 679.19 m`, `wetSampleCount: 0` |
| Approach Bearing (Primary) | `0°` (`+s` ridge start `900 m` out; camera `lookYawDeg: 180°`, `lookPitchDeg: -0.56°`) |
| Day Time (`t`) | `0.35` |
| Playable `/r/` URL | `/r/sill-weir/fon-bol/22.745,-29.768?t=0.35&look=180,-0.6&alt=1.7&class=small&terrainVersion=2` |

## Pinned Approaches (1 Primary + 2 Alternates)

| Role | Bearing (`startOffsetM`) | Start Pos (`ts0, s, u, h`) | Look (`yaw°, pitch°`) | Min / Max Route `h` | Channel Dip | Max Slope | Cave Clearance | Sightline (`900m / 220m / 50m`) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `primary` | `0°` (`900 m`) | `272739, 25.33, -214435.11, 696.25 m` | `180.0°, -0.56°` | `666.18 / 696.25 m` | `14.95 m` | `0.240` | `145.3 m` | Clear / Clear / Clear |
| `alternate-1` | `112.5°` (`900 m`) | `272719, 60.92, -213603.62, 599.25 m` | `292.5°, +5.60°` | `599.25 / 681.13 m` | `81.88 m` | `0.327` | `71.8 m` | Clear / Clear / Clear |
| `alternate-2` | `292.5°` (`900 m`) | `272730, 45.75, -215266.60, 761.18 m` | `112.5°, -4.68°` | `681.13 / 761.18 m` | `0.00 m` | `0.232` | `248.7 m` | Clear / Clear / Clear |

### Annotated Primary Route (`0°`, `900 m -> 0 m -> 900 m`)

- `900 m` (`h = 696.25 m`, slope `0.08`): Elevated ridge overlook (`1.7 m` eye height `697.95 m`) with unobstructed line of sight across the valley to the tower crown (`681.13 + 12 m`).
- `600 m -> 400 m` (`685.6 m -> 668.4 m`): Smooth dry descent (`slope <= 0.16`) into the dry floor.
- `300 m -> 200 m` (`minRouteH = 666.18 m`, `h220 = 667.7 m`, `h200 = 669.0 m`): Dry valley/channel trough `14.95 m` below tower elevation (`channelDipM = 14.95 m`), with clear sightline ahead.
- `200 m -> 0 m` (`669.0 m -> 670.6 m -> 681.13 m`): Steady uphill climb (`maxRouteSlope = 0.240 <= 0.45`) onto the dry `24 m x 24 m` south rim-terrace bench and into `ls-8` repair interaction radius (`18 m`), returning smoothly along the same walkable corridor back to `696.25 m`.

## Bounded Fixed Seed Scan & Rejected Candidates

Scanned `WATER_HOUSE_FIXED_SEED_SET` (8 seeds, `terrainVersion: 2`):
- `pristine-control` (`amber-hollow`, `pristine`): empty (`pristine-ring`).
- `orbital-unsupported` (`amber-hollow`, natural `orbital`): empty (`unsupported-kind` — no `light-segment`).
- `basne-gen-artificial` (`basne-gen`, `light=artificial`, `failing`): `ls-8` (`buried-or-elevated`, `foundation-slope-exceeded` `maxPadSlope=1.587`, `no-clear-approach`), `ls-11` (`buried-or-elevated`, `foundation-slope-exceeded` `maxPadSlope=0.827`, `no-clear-approach`).
- `copper-flume-natural` (`copper-flume`, natural `artificial`, `weathered`): `ls-7` (`buried-or-elevated`, `foundation-slope-exceeded` `maxPadSlope=1.132`, `no-clear-approach`).
- `ash-weir-artificial` (`ls-12`, score `24.39`), `clear-runnel-artificial` (`ls-10`, score `19.27`), `ridge-flume-natural` (`ls-10`, score `-9.58`): accepted backup candidates, outscored by `sill-weir` (`ls-8`, score `120.03` + natural scheme preference).
- Rejected bearings on `sill-weir ls-8`: `135°` (`submerged-or-wet`, `steep-route-slope`, `cave-collision-hazard`, `sightline-occluded`), `202.5°` (`steep-route-slope > 0.45`), `270°` (`cave-collision-hazard` `-7 m` into sinkhole collar).
- Option B excluded-window check (`cylinderPresets.bandedCylinder`, `bands: 6`): synthetic window-strip placement and cross-boundary approaches rejected deterministically with `window-excluded`.

## Reproduction Commands & Stage Checks

- Unit suite (`packages/worldgen/src/faults/water-house.test.ts`, 9 tests):
  `pnpm --filter @arcward/worldgen exec vitest run --project node src/faults/water-house.test.ts` -> 9/9 passed.
- Biome & TypeScript (`packages/worldgen`):
  `pnpm --filter @arcward/worldgen exec biome check src/faults/water-house-types.ts src/faults/water-house.ts src/faults/water-house.test.ts workbench/water-house.ts && pnpm --filter @arcward/worldgen exec tsc --noEmit -p tsconfig.json` -> clean.
- Stage 1 off-GPU check (recorded after this log write; see PR comments for exact SHA check result).

## Limitations & Pending Stage 2 Verification

- Live Explore walk (without flight or debug movement) and deployed-skeleton replay URL check (`/r/sill-weir/fon-bol/22.745,-29.768?t=0.35&look=180,-0.6&alt=1.7&class=small&terrainVersion=2`) require `[chromium-slot]` during Stage 2 and are not yet run in Stage 1 (`0` Chromium policy).
