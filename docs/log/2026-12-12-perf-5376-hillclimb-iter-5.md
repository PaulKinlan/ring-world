# Track B CPU Hill-Climbing Iteration #5: Notable Features Walk-Probe & Zero-Import Base-5 WASM (`Refs #5376, Refs #5374`)

- **Date:** 2026-12-12
- **Agent:** `[antigravity hydrogen-l-tf-high]` (`worldgen-terrain`)
- **Scope:** Strictly inside `packages/worldgen/src/features/**` + this log (`0` edits to `terrain/**`, `water/carve/**`, or any other package).

## 1. Cross-Subsystem CPU Profile (`origin/main`)

Before optimizing, pure-CPU subsystems inside `packages/worldgen` were benchmarked and sampled with V8 CPU profiling (`node:inspector/promises`):

- `overview`: `generateOverview` (`great` `16384x32`) `18.85 ms`, `applyOverviewPlants` `21-25 ms`, `applyInlandWater` `0.67-0.80 ms`.
- `life/placement`: `placePlants` (`great`, 40 tiles) `35.67 ms` (`~0.89 ms/tile`).
- `caves`: `queryNearbyCaveEntrances` `12.82 ms` / 200 queries, `caveSampleInto` `2.69 ms` / 50k.
- `climate`: `climateAt` `12.64 ms` / 50k.
- `features`: **`featuresNear` (`great` `89.60 ms` / 20 fresh locs, `small` `129.44 ms` / 20 fresh locs, `great` `126.05 ms` / 2000 warm locs) + `sectorFeatures` (`106.93 ms` / 16 `great`, `203.53 ms` / 16 `small`)**, and `src/features/features.test.ts` was `@arcward/worldgen`'s slowest Node test (`4.0 s`).
  - Breakdown on 20 fresh `great` `featuresNear` queries (`2,976` cells: `1,817` direct, `39` deepSkip, `311` quadHit, `809` quadMiss): `gatherRegion = 23.68 ms (31.5%)`, `quadSnap = 24.34 ms (32.3%)`, `directProbe = 17.67 ms (23.5%)`, `deepSeaReprobe = 1.17 ms (1.6%)`, `stencil + vista = 8.43 ms (11.2%)`.

## 2. Hypotheses, WAT-vs-TS Decisions & ABBAABBA Statistical Gates

All parity gates verified `0-ULP` bit-exactness (`Object.is` / hex float64) against an `origin/main` baseline snapshot of **4,331 features** (`small`, `bishop`, `tuned`, `orbital`, `great`, covering `s = 0` seam wraps, rim bounds, varying radii) with **`0` diffs**.

| ID | Candidate | `classifyWatVsTsCandidate` | Outcome | Notes |
| --- | --- | --- | --- | --- |
| `H1` | Lazy disk-wide `gatherRegion` + `walk-probe.ts` (`probeStandableInSet`, `snapToStandableNearInSet`, `probeAdjacentWaterInSet`) + dead `seenSectorRefs` removal & LRU promotion in `walking.ts` | `ALGO_TS_FIRST` (`roiScore=5`, host callbacks/allocations) | **KEEP** | Eliminated 5x per-cell `carvePoint` / `gatherRegion` overhead (`89.60 -> 48.00 ms` initial `great` probe). |
| `H2` | Zero-import `walk-base5-kernel.wat` (`3,823 B <= 4,096 B`, `0` imports) fused `fbm+ridged` + 27-slot octave gradient cache + early underwater (`status=2`) & steep-`dhds` (`status=3`) exits + exact 2-stage JS `dsin` terraced completion (`walk-wasm/index.ts`) | `WAT_RECOMMENDED` (hot pure-math inner loop, 0 allocations, 0-ULP) | **KEEP** | **`600x5` `0-ULP` `Object.is` exact** (including `s = 0` seam wrap); `ABBAABBA` (`20` reps x `600` pts): `19.7521 -> 12.1789 ms` (`-38.3%`, `8/8` paired wins, zero IQR overlap). |
| `H3` | 32-slot `(fxI, fyI)` octave gradient cache inside `$evalFbmSingle` + flat `0..8` Voronoi loop + `$evalBase12` helper in `features-probe-kernel.wat` (`4,074 B <= 4,096 B`) | Existing legacy WASM kernel (`-12 B` smaller than `origin/main` `4,086 B`) | **KEEP** | Verified `5/5` `wasm.test.ts` + `4,331` features `0` diffs; `ABBA` on `40` `great` + `40` `small`: `50.73 -> 44.92 ms` (`-11.5%`). |
| `H4` | Hoist `du`/`duSq` row distance check out of inner `cs` loop & elide `floorMod` when `[minCs, maxCs] ⊂ [0, cellsAroundS)` in `walking.ts` | `ALGO_TS_FIRST` (`-10` LOC `cellMinDistSq`) | **KEEP** | Reduced `walking.ts` to `597 <= 600` LOC and improved warm lookup loop. |

### Combined `ABBAABBA` Paired Gates (`evaluateHillClimbGate`, 8/8 paired trials, child-process isolated)

- **`H2-walk-base5-wasm` (`600 x 5` terrain probes x 20 reps):** `19.7521 -> 12.1789 ms` (**`-38.3%`**, `8/8` paired wins, baseline IQR `[19.679, 20.015]`, cand IQR `[12.077, 12.305]`, zero overlap, `status: keep`).
- **`iter5-features-great-cold` (`30` fresh `great` `featuresNear` queries):** `21.9682 -> 16.2982 ms` (**`-25.8%`**, `8/8` paired wins, baseline IQR `[21.040, 22.488]`, cand IQR `[16.097, 16.740]`, zero overlap, `status: keep`).
- **`iter5-features-small-cold` (`30` fresh `small` `featuresNear` queries):** `8.7815 -> 2.6970 ms` (**`-69.3%`**, `8/8` paired wins, baseline IQR `[8.546, 9.043]`, cand IQR `[2.634, 2.745]`, zero overlap, `status: keep`).
- **`iter5-features-great-warm` (`1,500` warm `great` `featuresNear` queries):** `13.1267 -> 6.4442 ms` (**`-50.9%`**, `8/8` paired wins, baseline IQR `[13.072, 13.573]`, cand IQR `[6.360, 6.969]`, zero overlap, `status: keep`).

## 3. WASM Budgets, Imports & File LOC Caps

- `packages/worldgen/src/features/walk-wasm/walk-base5-kernel.wasm`: **`3,823 B <= 4,096 B`**, **`0` WASM imports** (`WebAssembly.Module.imports === []`).
- `packages/worldgen/src/features/wasm/features-probe-kernel.wasm`: **`4,074 B <= 4,096 B`** (legacy `env.dsin`, `env.dcos` imports only, shrunk from `4,086 B`).
- All modified/new TypeScript files strictly within `max-loc` caps (`walking.ts` `597 <= 600`, `walk-probe.ts` `430 <= 600`, `walk-wasm/index.ts` `325 <= 600`, `walk-probe.test.ts` `<= 600`).

## 4. Verification Summary

- `node packages/worldgen/src/features/wasm/build.ts --check`
- `node packages/worldgen/src/features/walk-wasm/build.ts --check`
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/features/walk-probe.test.ts src/features/wasm.test.ts src/features/features.test.ts`
- `TURBO_FORCE=true pnpm check --strict --browser=none`
