# Perf Log — Track B CPU Hill-Climbing Iteration #4 (`Refs #5376`, Design 64)

- **Date:** 2026-12-12
- **Agent:** `[antigravity hydrogen-l-tf-high]` (`light`)
- **Branch:** `antigravity/perf-5376-hillclimb-iter-4` (cut from `origin/main` `d7456acba`)
- **Scope:** `packages/sim/src/ecology/**` (`state.ts`, `local-cache.ts`, `ecology.test.ts`), strictly disjoint from `fauna/**`, `worldgen/**`, `render/**`, and `apps/web/**`.

## 1. Whole-Sim & Light Profiling (Non-Fauna Hotspot Discovery)

Profiled non-fauna `@arcward/sim` systems (600 ticks, `presets.great`, all flags active) and `@arcward/light` scalar/batch paths on `d7456acba`:

- `player`: `18.59 ms` (`30.98 us/t`, dominated by `worldgen` `sweepCapsule` / `wasm/217a1176`)
- **`ecology`: `3.62 ms` (`6.03 us/t`)** — top non-worldgen simulation tick hotspot (`cellHealthScore` + `populateLocalSample`)
- `survival`: `3.43 ms` (`5.71 us/t`, `1.86 us/t` standalone)
- `system-space`: `1.82 ms` (`3.03 us/t`)
- `weather-terminator`: `1.81 ms` (`3.02 us/t`)
- `water`: `1.63 ms` (`2.72 us/t`)
- `packages/light/src/` (`50k` calls): `squares` WASM `14.74 ms` vs TS `21.49 ms`, `orbital` WASM `9.70 ms` vs TS `10.84 ms`, `lightAtBatchWithFaultsInto(great, 1024)` `66.88 us/batch` (`< 1 us/frame` amortized in sim).

`classifyWatVsTsCandidate` (`tools/bench/src/auto-research/wat-vs-ts.ts`) verdict:

- `ALGO_TS_FIRST` (`ROI = 10`) for `sim/ecology stepEcologySim + populateLocalSample (presets.great)` — high 60 Hz frame frequency and direct host-callback/scalar memoization leverage before any WASM boundary.
- `ALGO_TS_FIRST` (`ROI = 4`) for `sim/survival tick (presets.great)`.
- `ALGO_TS_FIRST` (`ROI = 10`) for `light/squares evalSquaresLightWasmInto` (deprioritized vs `sim/ecology` due to low amortized tick share and broad `render`/`worldgen` dependency fan-out).

## 2. Design 64 `ABBAABBA` Gate & Parity Rules

Using `evaluateHillClimbGate` (`tools/bench/src/auto-research/hillclimb.ts`) with `buildInterleavedSchedule('ABBAABBA', 2)` (`8` pairs per workload, `requireNonOverlappingIqr: true`, `minImprovementPct: 2.0`):

- **Parity:** `0-ULP` (`Object.is` on all scalar fields + raw `Uint8Array` IEEE-754 byte equality on `densities` and all `sampleLocalEcologyBatch` outputs) across `eco-great` and `eco-small`, exercising stationary ticks, moving ticks, queued `queueEcologyDelta`/`queueEcologyDamage`, mid-slice & step commit boundaries, and batch probes.
- **Exact FP rules preserved:** Kept `/ C` (`sAbs / C`) and `/ halfW` (`pos.u / halfW`) division and `grid.current[base + s] / ECOLOGY_Q_MAX` division verbatim (no multiply-by-reciprocal transforms).
- **LOC guardrails:** `packages/sim/src/ecology/state.ts` reduced from `666` LOC (`max-loc` cap = `666`) to `533` LOC; new `packages/sim/src/ecology/local-cache.ts` = `359` LOC (`<= 600`).

## 3. Hypotheses Evaluated (Kept & Reverted)

### A vs A Baseline Calibration (`H0-calib`)

- `stationary-60hz`: `3.657 vs 3.565 us` (`REVERT-NEUTRAL`)
- `moving-60hz`: `3.576 vs 3.585 us` (`REVERT-REGRESSION`)
- `active-stepping`: `29.785 vs 29.577 us` (`REVERT-NEUTRAL`)
- `batch-64-probes`: `8.496 vs 8.603 us` (`REVERT-REGRESSION`)

### Hypothesis H1 (**KEPT**): `local-cache.ts` Exact-Pose, Cell-Gradient, Seed-Bias & Ring-Invariant Cache

**Design:**
1. Pre-cache per-`RingSpec` invariants (`ringC`, `ringTiles`, `ringHalfW`, `ringSterile`, `ringHasOptionB`) keyed by `ring` reference (`syncEcologyRingCache`) with in-bounds fast-path avoiding `floorMod` calls while preserving `0-ULP` `/ C` division.
2. Memoize `(col, row, stepIndex, mutationEpoch)` cell-neighborhood gradients (`migrationGradS`, `migrationGradU`) so intra-cell movement across sub-cell `RingPos` coordinates reuses the 4 `cellHealthScore` scans at `O(1)`.
3. Memoize `(grid.seed, season.phaseQ16)` `hashSeedU32` + `Math.sin(...)` into `seedMigrationBiasRad`.
4. Guard `stepEcologySim` refresh of `rt.localSample` with `stepNeedsLocalSampleRefresh` checking `Object.is(pos.ts0/s/u)`, `grid.stepIndex`, `season.phaseQ16`, and `cache.mutationEpoch`. Pass `recordPose = false` in `sampleLocalEcologyAt` so external queries do not clobber the view pose cache, and call `invalidateEcologySampleCache` on `resetGridState`, `flushQueuedImpulses`, immediate `!grid.inStep` `queueEcologyDelta`/`queueEcologyDamage`, `commitEcologyStep`, and `importEcologySnapshot`.

**Measurements vs `origin/main` (`d7456acba`):**
- Parity: `0-ULP` `Object.is` + IEEE-754 bytes across all checks.
- `stationary-60hz`: **KEEP** (`3.742 -> 0.089 us`, **-97.62%**, `8/8` wins, zero IQR overlap).
- `moving-60hz`: **KEEP** (`3.626 -> 0.298 us`, **-91.79%**, `8/8` wins, zero IQR overlap).
- `active-stepping`: **KEEP** (`31.879 -> 28.266 us`, **-11.33%**, `7/8` wins, zero IQR overlap).
- `batch-64-probes`: **KEEP** (`8.847 -> 6.055 us`, **-31.56%**, `8/8` wins, zero IQR overlap).

### Hypothesis H2 (**KEPT**): Hoisted Batch Coordinate Normalization (`writeNormalizedCoordsBatch`)

**Design:**
Added `writeNormalizedCoordsBatch(cache, ring, positions, coords)` sharing `computeNormS`/`computeNormU` with `populateLocalSampleCached`, hoisting `syncEcologyRingCache` and `C`/`tiles`/`halfW` finiteness checks outside the probe loop in `sampleLocalEcologyBatch`, and reusing cached `ringSterile` and `ringHasOptionB`.

**Incremental Measurements vs `H1`:**
- Parity: `0-ULP` `Object.is` + IEEE-754 bytes.
- `batch-64-probes`: **KEEP** (`5.902 -> 4.800 us`, **-18.67%**, `8/8` wins, zero IQR overlap).
- Other 3 workloads: `REVERT-NEUTRAL` (`< 2.6%`, untouched by H2).

### Hypothesis H3 (**REVERTED**): Inline TypedArray Loop Output Copy in `wasm/index.ts`

**Design tested:** Replaced `coordsSNormUNorm.subarray` + `rt.f32.set` + `.subarray()` output `.set()` copies for `<= 256` queries in `sampleAndSummarizeBatch` (`packages/sim/src/ecology/wasm/index.ts`) with scalar JS loops.

**Measurements vs `H1+H2`:**
- `stationary-60hz`: **REVERT-REGRESSION** (`0.093 -> 0.093 us`, `+0.22%`, `5/8` wins).
- `moving-60hz`: **REVERT-NEUTRAL** (`0.329 -> 0.321 us`, `-2.53%`, IQRs overlap).
- `active-stepping`: **REVERT-REGRESSION** (`28.096 -> 28.707 us`, `+2.18%`, `3/8` wins).
- `batch-64-probes`: **REVERT-NEUTRAL** (`5.310 -> 5.089 us`, `-4.15%`, `cand Q3=5.639 >= base Q1=5.068`).
- `wasm.test.ts` (`256q` budget): regressed from `0.0281 ms` to `0.0497 ms` because V8's `TypedArray.prototype.set(subarray)` uses native `memcpy` faster than element-by-element JS loops. Reverted `packages/sim/src/ecology/wasm/index.ts` completely.

## 4. Final Cumulative `H1+H2` Gate & Verification (`origin/main` vs Final Code)

**Final Cumulative `ABBAABBA` Gate (`origin/main` `d7456acba` vs final `H1+H2`):**
- Parity: `ok: true` (`0-ULP Object.is + IEEE-754 bytes across stationary/moving/queued/batch`)
- `stationary-60hz`: **KEEP** — `3.694 us` (`Q1=3.646, Q3=3.752`) -> `0.084 us` (`Q1=0.082, Q3=0.090`), **`-97.72%`** (`-3.610 us`), `8/8` wins, zero IQR overlap.
- `moving-60hz`: **KEEP** — `3.558 us` (`Q1=3.535, Q3=3.575`) -> `0.275 us` (`Q1=0.272, Q3=0.391`), **`-92.27%`** (`-3.283 us`), `8/8` wins, zero IQR overlap.
- `active-stepping`: **KEEP** — `30.136 us` (`Q1=29.906, Q3=31.068`) -> `26.488 us` (`Q1=26.279, Q3=27.514`), **`-12.11%`** (`-3.648 us`), `8/8` wins, zero IQR overlap.
- `batch-64-probes`: **KEEP** — `8.416 us` (`Q1=8.116, Q3=8.995`) -> `5.000 us` (`Q1=4.853, Q3=5.378`), **`-40.59%`** (`-3.416 us`), `8/8` wins, zero IQR overlap.

**Checks Run:**
- `pnpm exec biome check --write packages/sim/src/ecology/` — clean (`11` files checked).
- `wc -l packages/sim/src/ecology/*.ts` — `state.ts` = `533` LOC (`<= 666`), `local-cache.ts` = `359` LOC (`<= 600`).
- `pnpm --filter @arcward/sim exec vitest run src/ecology/` — `2/2` test files, `17/17` tests passed in `2.69 s` (including new `0-ULP` memoization & mutation invalidation regression test in `packages/sim/src/ecology/ecology.test.ts`).
