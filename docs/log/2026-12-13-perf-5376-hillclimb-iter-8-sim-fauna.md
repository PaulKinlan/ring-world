# 2026-12-13 — CPU & Fixed-Width `v128` SIMD Hill-Climb Iter #8 (`packages/sim/src/fauna/**`, Refs `#5376`)

- **Tool / Model:** Antigravity (Gemini 3.1 Pro)
- **Branch:** `antigravity/perf-5376-hillclimb-iter-8-sim-fauna`
- **Issue:** Refs `#5376` (targeting the `85.6%–95.4%` `@arcward/sim` CPU tick share identified by `bench-sim-suite` in `packages/sim/src/fauna/**`)
- **Scope:** Strictly `packages/sim/src/fauna/**` and this log file (zero edits to `packages/core/**`, `packages/sim/package.json`, benchmarks, or `apps/web/**`).

## 1. Baseline Dissection & Hot-Path Profile

Before changing any code, we built an immutable bundled `origin/main` baseline (`773e17f07`) and dissected where `@arcward/sim` fauna CPU time actually lives in native Node `v26.8.2` (`--no-liftoff` for steady-state TurboFan execution):

1. **Creature steering (`stepCreaturesInPlace`, 192 creatures):**
   - `fauna-kernel.wasm` (`4,086 B`, `1/1` static `64 KiB` page, `0` imports) already used 2-wide `f64x2`/`i64x2` SIMD (`#5105`), yet `62%–94%` of `exports.steer()` was still spent in the `3×3` boid loop (`50 m` cells, `9` cell lookups/creature, `flatIdx` reload + `j !== i` branch on every flocking neighbor, and every creature falsely tripping its own rare `$sep_loop` slow path because self `d2 == 0 < sepRadiusSq`).
   - Pass 2 recomputed `$bucket_coord(relS)` and `$bucket_coord(relU)` (`384` calls/tick) even though Pass 1a already stored `creatureBucket[i]`.
   - `exports.post()` invoked `$floor_mod(rawGait, TWO_PI)` (`192` `f64.div` instructions/tick) even when `0 <= rawGait < TWO_PI`.
   - Pure-TS `stepCreaturesInPlaceTs` used an intrusive linked-list spatial hash (pointer chasing across scattered slots), always took `Math.sqrt(distSqPlayer)`, called `deltaPosS` with unconditional `%`, and ran `floorMod` + `faunaSin`/`faunaCos` separately.
2. **Herd steering & drift (`steerHerds` + `advanceHerds`, 72 herds):**
   - `stepFauna` ran `steerResidentHerdsSeasonalAndBeckon` followed immediately by `stepCreaturesInPlace` → `advanceHerdsInPlace`, performing **two** full JS↔WASM marshaling round-trips per tick for the same 72 herds.
   - `herd-kernel.wat` (`3,780 B`, `1/1` static `64 KiB` page, `0` imports) computed `det_trig(x, 1)` and `det_trig(x, 0)` separately (`432` Cody-Waite reductions/tick) and ran unconditional `f64.div` in `$floor_mod`, `$wrap_pi`, and `$delta_pos_s`.
   - Both pure-TS `steerResidentHerdsSeasonalAndBeckonTs` and `herd-wasm/runtime.ts` divided every cell species Q16 biomass entry by `ECOLOGY_Q_MAX` inside the inner species loop (`~2,000` scalar divisions/tick).
3. **Full `stepFauna` (`great` preset + live `ecology`):**
   - `~8–10 µs/tick` is external `defaultGround.heightAt` (`10–14` staggered probes at the `0.8 m` cache threshold); the remaining `~9–11 µs/tick` (WASM) / `~28–30 µs/tick` (TS) is in `packages/sim/src/fauna/**`.

## 2. Iterative Paired `ABBAABBA` Hypotheses (Kept vs. Honestly Rejected)

All hypotheses were evaluated via in-process interleaved `ABBAABBA` (`14–16` pairs, `--no-liftoff`) against the immutable `origin/main` bundle and verified for strict `0-ULP` bit-exact parity (`BigUint64Array`/`Uint32Array` bitwise equality) between Pure JS/TS and WASM.

| Hypothesis | Description | Outcome | Key Evidence |
| --- | --- | --- | --- |
| **H1 (`ALGO_TS_FIRST`)** | Added shared-reduction `faunaSinCos` in `det-trig.ts`; moved pure-TS creature steering into `steering-ts.ts` with contiguous counting-sort flat SoA + `NaN` self-skip, lazy `distPlayer` `sqrt`, fast-path `deltaPosSFast`/`writeNormalizedTileSFast`, fused single-pass integration+ground+gait; cached ring invariants (`cachedCellsAround`, `cachedOptBPairs`, `speciesSeedAngle`) and 256-entry ecology cell dedup cache in `state.ts`. | **KEPT** | `TS advanceHerds` `-30.0%`, `TS stepCreatures (8flocks)` `-12.6%`, `TS steerHerds` `-54.7%`, `TS stepFauna stationary` `-25.7%` (all non-overlapping IQRs, `0-ULP` vs unmodified WASM). |
| **H2-rejected-A** | 4-wide `f32x4`+`i32x4` boids with 4-aligned bucket padding + per-bucket AABB + species bitmask (`4,699 B`). | **REVERTED** | Over `4,096 B` cap and regressed `spread` by `+21.9%` (`12.98 → 15.82 µs`) from scatter/AABB overhead and `f32→f64` reloads on `vFlock` hits. |
| **H2-rejected-B** | Unpadded 4-wide `f32x4`+`i32x4` + scalar tail (`4,292 B`). | **REVERTED** | Over `4,096 B` cap and regressed `8flocks` by `+17.8%` (`47.40 → 55.86 µs`) from `f64` distance recomputation on `vFlock` hits. |
| **H2-rejected-C** | Combined `vNear = f64x2.lt(vD2, vNearSq)` outer branch guard around `$sep` + `$flock` (`4,122 B`). | **REVERTED** | Over `4,096 B` cap and regressed `dense` by `+14.7%` due to extra branch mispredictions. |
| **H2 (Kept)** | Compacted `fauna-kernel.wat` (`4,093 B <= 4,096 B`, Fixed-Width `v128` `f64x2`/`i64x2` only, `0` Relaxed SIMD) + matching `steering-ts.ts`: `32 m` power-of-2 spatial hash (`1/32 = 0.03125`, `2.44×` smaller `3×3` search area with zero false negatives for `<= 32 m` radii), **row-coalesced interior `3×3` traversal** (`1 <= cgx <= 14` scans `[bucketStart[b0], bucketStart[b0+3])` in one contiguous SIMD loop preserving exact `0-ULP` order), `NaN` self-skip on `flatRelS[myPos]` (eliminates `192` self-separation slow-path hits + `flatIdx` reload), interleaved `flatVelSU` + `f64x2` `vAlign`/`vCoh` accumulators, `i64x2.bitmask` flocking dispatch, cached `creatureBucket[i]` in Pass 2 (`0` `$bucket_coord` calls), lazy `distPlayer` `sqrt`, and `$floor_mod` fast-path skipping `192` `f64.div`/tick in `post`. | **KEPT** | Isolated H1→H2: `WASM stepCreatures (192 spread)` `-26.5%` (`14/14` wins), `WASM stepCreatures (192 8flocks)` `-23.4%`, `TS stepCreatures (spread/8flocks)` `-18.2%` / `-22.0%` (all non-overlapping IQRs, `0-ULP` TS↔WASM parity). |
| **H3 (Kept)** | `herd-kernel.wat` (`3,909 B <= 4,096 B`, scalar WASM + multi-value): single-reduction `(func $det_sincos (result f64 f64))` cutting herd Cody-Waite trig work in half, fast-path `$floor_mod`/`$wrap_pi`/`$delta_pos_s`, and fused `steerAndAdvance` export eliminating the duplicate 72-herd JS↔WASM marshaling pass in `stepFauna`; bounds-verified dense ecology loop in `herd-wasm/runtime.ts`. | **KEPT** | Isolated H2→H3: `WASM advanceHerds (72)` `-32.0%` (`13/14` wins, non-overlapping IQR); `WASM stepFauna stationary` `-7.0%`. |
| **H4 (Rejected)** | Slice-scoped copy-in views for `n < 192` + `dirtyCount === 0` `groundCache` copy-out skip in `wasm/index.ts`. | **REVERTED** | `WASM stepFauna stationary`: `17.27 → 17.28 µs` (`+0.1%`, `8/16` wins — pure noise; `TypedArray.set` of 192 slots is already ~30 ns `memcpy`). Reverted cleanly to avoid +109 LOC of dead complexity. |
| **H5 (Kept)** | Exact integer Smi `totalBioQ16` summation before a single `/ ECOLOGY_Q_MAX` division in both `state.ts` and `herd-wasm/runtime.ts` (`12×` fewer `f64` divisions per unique ecology cell, zero intermediate rounding drift). | **KEPT** | `WASM steerHerds (great+eco)` `3.20 → 3.16 µs` (non-overlapping IQR), `TS steerHerds` `-2.7%`, `0-ULP` TS↔WASM parity. |

## 3. Final Paired `ABBAABBA` Results (`origin/main` vs. Final `H1+H2+H3+H5`)

Measured with `PAIRS=16 node --no-liftoff` (in-process interleaved `ABBAABBA`, medians and `[Q1, Q3]` IQRs in `µs/tick`):

| Benchmark | `origin/main` (µs, med `[Q1, Q3]`) | Final (µs, med `[Q1, Q3]`) | Median Δ | Pairwise Δ | Pair Wins | IQR Separation |
| --- | --- | --- | --- | --- | --- | --- |
| `TS advanceHerds (72)` | `1.85 [1.83, 1.86]` | **`1.31 [1.30, 1.32]`** | **`-29.0%`** | `-29.4%` | `16/16` | **Non-overlapping** |
| `WASM advanceHerds (72)` | `1.10 [1.09, 1.17]` | **`0.76 [0.76, 0.80]`** | **`-30.9%`** | `-31.0%` | `16/16` | **Non-overlapping** |
| `TS stepCreatures (192 spread)` | `35.37 [34.23, 35.87]` | **`26.54 [26.05, 27.10]`** | **`-25.0%`** | `-24.0%` | `15/16` | **Non-overlapping** |
| `WASM stepCreatures (192 spread)` | `19.08 [18.40, 19.51]` | **`14.49 [13.96, 15.05]`** | **`-24.1%`** | `-24.7%` | `16/16` | **Non-overlapping** |
| `TS stepCreatures (192 8flocks)` | `91.01 [88.53, 91.99]` | **`63.00 [61.27, 63.91]`** | **`-30.8%`** | `-31.2%` | `16/16` | **Non-overlapping** |
| `WASM stepCreatures (192 8flocks)` | `48.49 [48.09, 49.99]` | **`37.09 [36.46, 37.75]`** | **`-23.5%`** | `-23.4%` | `16/16` | **Non-overlapping** |
| `TS steerHerds (great+eco)` | `14.41 [14.34, 14.67]` | **`6.41 [6.38, 6.51]`** | **`-55.5%`** | `-55.3%` | `16/16` | **Non-overlapping** |
| `WASM steerHerds (great+eco)` | `3.69 [3.52, 3.77]` | **`3.17 [3.14, 3.20]`** | **`-13.9%`** | `-13.8%` | `15/16` | **Non-overlapping** |
| `TS stepFauna stationary (great+eco)` | `37.61 [36.27, 39.92]` | **`28.53 [26.92, 36.72]`** | **`-24.1%`** | `-22.2%` | `14/16` | Win (`14/16`) |
| `WASM stepFauna stationary (great+eco)` | `19.87 [19.27, 20.60]` | **`18.11 [17.43, 18.41]`** | **`-8.8%`** | `-9.8%` | `15/16` | **Non-overlapping** |
| `TS stepFauna 150 m/s (great+eco)` | `30.58 [28.86, 34.84]` | **`21.57 [18.87, 24.72]`** | **`-29.5%`** | `-30.8%` | `16/16` | **Non-overlapping** |
| `WASM stepFauna 150 m/s (great+eco)` | `16.25 [13.79, 18.73]` | **`14.46 [12.98, 16.34]`** | **`-11.1%`** | `-10.7%` | `15/16` | Win (`15/16`) |

## 4. Design 70 3-Way Comparison & Memory Residency

### 3-Way Kernel Comparison (Same `32 m` Row-Coalesced Algorithm, `192` Creatures, `0-ULP` Parity)

| Scenario (`n = 192`) | Pure JS/TS (`steering-ts.ts`, end-to-end) | Scalar WASM (`0` SIMD control, `3,857 B`, kernel) | Fixed-Width `v128` SIMD WASM (`4,093 B`, kernel / end-to-end) | SIMD vs. Scalar (kernel) | SIMD vs. Pure JS/TS (end-to-end) |
| --- | --- | --- | --- | --- | --- |
| `spread` | `26.54 µs` | `12.02 [12.00, 12.13] µs` | **`11.22 [10.97, 11.32] µs`** / **`14.49 µs`** | **`-6.6%` (non-overlapping)** | **`1.83×` faster** |
| `8flocks` | `63.00 µs` | `25.99 [25.47, 26.31] µs` | **`25.68 [25.40, 25.94] µs`** / **`37.09 µs`** | `-1.2%` | **`1.70×` faster** |
| `dense` (`40×40 m`) | — | `43.41 [43.26, 43.89] µs` | **`42.12 [41.80, 42.52] µs`** (kernel) | **`-3.0%` (non-overlapping)** | — |

### WASM Residency, Cold Start & Determinism Audit

| Artifact | Size (Budget `<= 4,096 B`) | Imports | Memory Pages (`initial / max`) | SIMD Profile | Eager Top-Level Decode | Cold Decode / Compile / Instantiate (med) |
| --- | --- | --- | --- | --- | --- | --- |
| `packages/sim/src/fauna/wasm/fauna-kernel.wasm` | **`4,093 B`** | `0` | **`1 / 1` (`64 KiB`, `0` `memory.grow`)** | Fixed-Width `v128` (`f64x2`/`i64x2`) only; **`0` Relaxed SIMD** | None (lazy on first `getFaunaSteeringWasmKernel()`) | `2.6 µs` / `9.3 µs` / `28.3 µs` |
| `packages/sim/src/fauna/herd-wasm/herd-kernel.wasm` | **`3,909 B`** | `0` | **`1 / 1` (`64 KiB`, `0` `memory.grow`)** | Scalar WASM 1.0 + multi-value; **`0` Relaxed SIMD** | None (lazy on first `getFaunaHerdWasmKernel()`) | `0.8 µs` / `4.3 µs` / `14.5 µs` |

Total linear memory across both modules remains unchanged at `128 KiB` (`2` static bounded pages, zero `memory.grow`, zero steady-state allocations).

## 5. Verification & No-SIMD Fallback Parity

- **Node 26 note:** Node `v26.8.2` removed the legacy `--no-experimental-wasm-simd` CLI flag (Fixed-Width WASM SIMD 1.0 is now standardized in V8 and rejected in `NODE_OPTIONS`). Both WASM kernels fail soft to the Pure JS/TS reference path if `WebAssembly.Module` compilation throws (e.g., on runtimes lacking SIMD or synchronous compilation), and we verified strict **`0-ULP` bit-exact fallback parity** across full multi-tick `stepFauna` (both `setFaunaWasmDisabledForTest(true)` and `setFaunaHerdWasmDisabledForTest(true)` active simultaneously) and explicit `32 m` edge-column wrap (`cgx ∈ {0, 1, 14, 15}`) tests in `wasm/wasm.test.ts` and `herd-wasm/wasm.test.ts`.
- **Part-1 checks run:**
  - `node packages/sim/src/fauna/wasm/build.ts --check`
  - `node packages/sim/src/fauna/herd-wasm/build.ts --check`
  - `pnpm --filter @arcward/sim typecheck`
  - `pnpm --filter @arcward/sim lint`
  - `pnpm --filter @arcward/sim test:node`
  - `TURBO_FORCE=true pnpm check --strict --browser=none`
- **Next:** Await `[chromium-slot]` grant from coordinator before running full browser check.
