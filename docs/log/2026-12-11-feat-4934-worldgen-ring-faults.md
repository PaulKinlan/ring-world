# 2026-12-11 — `worldgen-ring-faults` (#4934)

- **Tool / Model:** Antigravity (`worldgen-terrain`)
- **Task:** `docs/tasks/worldgen-ring-faults.md` (`Closes #4934`, design `docs/design/55-repairs-you-can-see-from-anywhere.md` — idea G5, *Repairs you can see from anywhere*, flag `?flags=ring-repairs`)
- **Branch:** `antigravity/feat-4934-worldgen-ring-faults` (off `origin/main` `03cfb6591`, post-`#4933` `contract-ring-faults`)
- **Scope:** `packages/worldgen/src/faults/**` + generated barrel `packages/worldgen/src/index.ts` + standalone workbench `packages/worldgen/workbench/faults.html` (linked in `workbench/index.html`) + this log. Flag-only foundation; zero light or render behaviour changes.

## What changed

1. **`packages/worldgen/src/faults/types.ts`:**
   - Constants `RING_REPAIRS_FLAG = 'ring-repairs'`, `MAX_RING_FAULTS = 16`, `FAULT_PARTY_MIN_WORK = 50`, `FAULT_COMMUNITY_MIN_WORK = 250`, scale classifier `classifyFaultScale(workNeeded)` (`'solo' | 'party' | 'community'`), and `FaultReachabilityResult` / `RingFaultDetail` types.
2. **`packages/worldgen/src/faults/reachability.ts`:**
   - `verifyFaultSiteReachable(ctx, fault)` walks every site's concrete access route in the generator's own terms:
     - `'cave'`: locates the real `CaveEntrance` via `queryNearbyCaveEntrances` and steps vertically down the shaft in `<= 3.5 m` increments calling `caveSampleInto` to confirm continuous dry carved air (`carveM > 0`, `!flooded`).
     - `'transit'`: verifies an anchoring `TransitStation` via `stationsNear` (plus `findTransitRoute` if buried).
     - `'foundation'`: accepts open starwell/cave shafts, accessible station vaults, or dry standable plain/basin surface columns with diggable cover (`<= 360 m`) seated on `foundationHeightAt`.
     - `'rim'`: rejects closed cylinders (`ends === 'caps'`); verifies a `rim-terminal` station or dry standable inner rim apron.
     - `'surface'`: verifies dry standable ground (or elevated sea-service pylon on pure ocean worlds).
   - Rejects sites beneath `foundationHeightAt`, outside `±halfWidthM`, or inside O'Neill Option B glass window strips (`isCavePosInOneillWindow` + `isTransitRingPosInOneillOptionBWindow`).
3. **`packages/worldgen/src/faults/sites.ts`:**
   - Deterministic site placement (`placeRepairSite`, `placeTransitLineFault`) binding sites to real broken/degraded transit corridors, rim express terminals, natural cave/starwell openings, and diggable foundation plains with Option B land-strip snapping (`snapTransitAbsSToOneillLandStrip`).
4. **`packages/worldgen/src/faults/faults.ts` (+ `index.ts`, `public.ts`, regenerated `src/index.ts`):**
   - `ringFaults(ctx): RingFault[]` and `describeRingFaults(ctx): RingFaultDetail[]` (cached per `RingContext` in a `WeakMap`, returning fresh array copies).
   - Zero faults on `'pristine'` rings; `2–3` on `'weathered'`; `6–8` on `'failing'`; `10–13` (capped `<= 16`) on `'wrecked'`.
   - Day-scheme fidelity: `'squares'` -> `'shadow-plate'` (both `'permanent-day'` and `'permanent-night'` on failing rings, distinct `plateIndex`) + `'transit-line'`; `'artificial'` -> 24-segment non-overlapping `'light-segment'` + `'transit-line'`; `'orbital'` -> `'transit-line'` only (unless a closed cylinder carries an `axial-line` in `spec.lightSources`). Zero literal `ringClass` checks; work scales smoothly via `dlog(circumferenceM)` and guarantees `solo`, `party`, and `community` spread on every ring with `>= 3` faults.
   - Integrates `generateRingHistory(spec)` to seed fault generation and map failure events (`ev-plate-stall`, `ev-rail-quench`, `ev-breach`, `ev-sea-drainage`, `ev-pump-failure`, `ev-orbital-precession`).
5. **`packages/worldgen/workbench/faults.html` + `packages/worldgen/workbench/index.html`:**
   - Standalone full-circumference Canvas 2D strip workbench plotting coarse terrain, affected fault spans, scaled repair pins, and live `verifyFaultSiteReachable` route checks (zero `innerHTML`).
6. **`packages/worldgen/src/faults/faults.test.ts` (written first, 8 tests):**
   - Determinism, cache immutability, tone progression (`pristine` = 0 -> `wrecked` <= 16), day-scheme matching, solo/party/community spread, lore linkage, disjoint plate/segment spans, positive reachability walks across 7 ring classes/cylinders/90%-ocean, and negative tampered-site rejection.

## Fault list for the default first ring

### 1. Default first-ring class (`amber-hollow`, `ringClass: 'small'`, `condition: 'failing'`, `light: 'orbital'`, `C = 72,614 km`, `7` faults, `60.2 ms` cold)

| ID | Kind | Scale | Work | Span (`start +len`) | Access | Site (`RingPos`) | Reachability walk | Access route |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `tl-0` | `transit-line` | solo | 18 | `0.074 +0.004` | `transit` | `ts0=87219, s=50.1, u=-91752, h=328.7 m` | OK (2 steps, drop 0.0 m) | Cut broken transit corridor `st:17:-1–st:18:-1`, serviced at `st:18:-1` |
| `tl-1` | `transit-line` | party | 78 | `0.194 +0.004` | `transit` | `ts0=220597, s=10.0, u=-151787, h=470471.3 m` | OK (3 steps, drop 0.0 m) | Cut broken transit corridor `st:46:-2–st:47:-2`, serviced at `st:46:-2` |
| `tl-2` | `transit-line` | community | 614 | `0.370 +0.005` | `transit` | `ts0=419982, s=33.0, u=-151787, h=470471.3 m` | OK (3 steps, drop 0.0 m) | Cut broken transit corridor `st:88:-2–st:89:-2`, serviced at `st:88:-2` |
| `tl-3` | `transit-line` | solo | 16 | `0.504 +0.005` | `transit` | `ts0=571509, s=21.9, u=-151787, h=470471.3 m` | OK (3 steps, drop 0.0 m) | Cut broken transit corridor `st:120:-2–st:121:-2`, serviced at `st:120:-2` |
| `tl-4` | `transit-line` | solo | 29 | `0.638 +0.005` | `transit` | `ts0=723754, s=56.4, u=-89367, h=591.6 m` | OK (2 steps, drop 0.0 m) | Cut broken transit corridor `st:152:-1–st:153:-1`, serviced at `st:152:-1` |
| `tl-5` | `transit-line` | solo | 14 | `0.801 +0.005` | `transit` | `ts0=914280, s=28.8, u=-82565, h=206.6 m` | OK (2 steps, drop 0.0 m) | Cut broken transit corridor `st:191:-1–st:192:-1`, serviced at `st:192:-1` |
| `tl-6` | `transit-line` | community | 430 | `0.906 +0.004` | `transit` | `ts0=1028243, s=54.2, u=-77483, h=155.4 m` | OK (2 steps, drop 0.0 m) | Cut broken transit corridor `st:216:-1–st:217:-1`, serviced at `st:216:-1` |

### 2. Companion light-scheme reference (`amber-hollow`, `presets.small` + `light: 'artificial'`, `condition: 'failing'`, `7` faults, `83.1 ms` cold)

| ID | Kind | Scale | Work | Span (`start +len`) | Access | Site (`RingPos`) | Reachability walk | Access route |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `ls-1` | `light-segment` | community | 486 | `0.042 +0.083` (seg 1) | `foundation` | `ts0=41897, s=32.0, u=54564, h=-27.7 m` | OK (11 steps, drop 153.5 m) | Foundation junction (153 m dig cover beneath dry plain) |
| `ls-5` | `light-segment` | party | 74 | `0.208 +0.042` (seg 5) | `cave` | `ts0=112604, s=7.8, u=-4980, h=1.0 m` | OK (3 steps, drop 5.2 m) | Subterranean relay inside mouth (`slot-cave`, 5 m descent) |
| `ls-8` | `light-segment` | solo | 25 | `0.333 +0.042` (seg 8) | `rim` | `ts0=173767, s=32.0, u=-144000, h=951.6 m` | OK (3 steps, drop 0.0 m) | Rim-wall apron installation (south rim terrace) |
| `ls-11` | `light-segment` | solo | 28 | `0.458 +0.042` (seg 11) | `foundation` | `ts0=235419, s=63.8, u=86735, h=217.5 m` | OK (127 steps, drop 439.9 m) | Foundation vault via starwell shaft (439 m descent) |
| `tl-0` | `transit-line` | solo | 24 | `0.744 +0.041` | `transit` | `ts0=385741, s=19.8, u=50008, h=100.4 m` | OK (2 steps, drop 0.0 m) | Cut broken transit corridor `st:15:1–st:16:1`, serviced at `st:16:1` |
| `tl-1` | `transit-line` | solo | 14 | `0.828 +0.055` | `transit` | `ts0=406952, s=19.1, u=65538, h=211.8 m` | OK (2 steps, drop 0.0 m) | Cut broken transit corridor `st:17:1–st:18:1`, serviced at `st:17:1` |
| `tl-2` | `transit-line` | community | 456 | `0.982 +0.036` | `transit` | `ts0=8806, s=24.2, u=-61964, h=195.9 m` | OK (2 steps, drop 0.0 m) | Cut broken transit corridor `st:20:-1–st:0:-1`, serviced at `st:0:-1` |

### 3. Shadow-plates reference (`amber-hollow`, `presets.great`, `condition: 'failing'`, `light: 'squares'`, `7` faults, `52.5 ms` cold)

| ID | Kind | Scale | Work | Span (`start +len`) | Access | Site (`RingPos`) | Reachability walk | Access route |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `sp-1` | `shadow-plate` | community | 731 | `0.037 +0.020` (`permanent-day`) | `rim` | `ts0=720771706, s=46.7, u=799999744, h=1898176.9 m` | OK (2 steps, drop 0.0 m) | Rim-wall installation at `st:14:2` (north rim terminal) |
| `sp-6` | `shadow-plate` | party | 111 | `0.222 +0.020` (`permanent-night`) | `cave` | `ts0=3488149746, s=13.9, u=14977264, h=102.1 m` | OK (48 steps, drop 164.2 m) | Subterranean relay inside mouth (`ice-hollow`, 164 m descent) |
| `sp-9` | `shadow-plate` | solo | 38 | `0.333 +0.020` (`permanent-day`) | `foundation` | `ts0=5157120395, s=46.2, u=-23942774, h=1.0 m` | OK (25 steps, drop 84.3 m) | Foundation vault via starwell shaft (84 m descent) |
| `sp-13` | `shadow-plate` | solo | 42 | `0.481 +0.020` (`permanent-night`) | `cave` | `ts0=7382415852, s=6.6, u=418656017, h=199.7 m` | OK (48 steps, drop 164.8 m) | Subterranean relay inside sinkhole (`sea-cave`, 164 m descent) |
| `tl-0` | `transit-line` | solo | 36 | `0.625 +0.003` | `transit` | `ts0=9391708563, s=2.6, u=336439146, h=257.5 m` | OK (2 steps, drop 0.0 m) | Cut broken transit corridor `st:187:1–st:188:1`, serviced at `st:187:1` |
| `tl-1` | `transit-line` | solo | 21 | `0.791 +0.004` | `transit` | `ts0=11939751820, s=45.9, u=494562442, h=463.2 m` | OK (2 steps, drop 0.0 m) | Cut broken transit corridor `st:237:1–st:238:1`, serviced at `st:238:1` |
| `tl-2` | `transit-line` | community | 686 | `0.941 +0.004` | `transit` | `ts0=14137878837, s=39.9, u=799999744, h=1898176.9 m` | OK (3 steps, drop 0.0 m) | Cut broken transit corridor `st:282:2–st:283:2`, serviced at `st:282:2` |

## Checks & measurements

- `@arcward/worldgen` `lint` (`567` files): `0` errors, `0` warnings.
- `@arcward/worldgen` `typecheck`: PASS.
- `faults.test.ts` + `workbench-index.test.ts`: `2/2` files, `11/11` tests PASS (`2.79 s`).
- Off-GPU `pnpm check --browser=none` (`101 s`, `19/19` repo checks in `3.4 s` + `14/14` Turbo tasks: `@arcward/worldgen:test:node` `144 passed | 1 skipped` / `801 passed | 1 skipped`, `@arcward/sim:test:node` `94 passed | 1 skipped` / `755 passed | 1 skipped`, `@arcward/collector:test:node` `44/44` / `330/330` + dry-run build, `@arcward/web:test:node` `330/330` / `1,960/1,960`): PASS.
- Full Chromium `pnpm check` (`@arcward/worldgen:test:browser`): queued for `[chromium-slot]` turn.
