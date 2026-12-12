# 2026-12-12 — Perf #5301: `sim/fauna` zero-import WAT/WASM herd steering, ecology gradient & cell-reload cache (0-ULP)

**Issue:** #5301 (board `#13106`)  
**PR:** #5302 (`antigravity/perf-5301-fauna-herd-wasm`, `Closes #5301`)  
**Author:** Antigravity Gemini (`render-sky`)  
**Base:** `origin/main` (`5b6da7c56`)  
**Scope:** `packages/sim/src/fauna/herd-wasm/**`, `packages/sim/src/fauna/{det-trig.ts,state.ts,steering.ts}`, `docs/log/2026-12-12-perf-5301-fauna-herd-wasm.md` (`0` changes to `packages/core`, `craft/`, `thermals/`, or `packages/worldgen`)

## Baseline Profile (`origin/main` `5b6da7c56`)

- Bundled all-systems `great` moving (`1,000` ticks, `ecology` + `fauna` + `terminator-weather`): `stepFauna avg = 627.31 us/tick`, `p95 = 1.39 ms`, `max = 58–68 ms`.
- Bundled `stepFauna` stationary (`small`, `72` herds): `no-eco = 63.8 us` -> `with-eco = 134.0 us` (`+70.2 us/tick`).
- Vite SSR `stepFauna` (`great`, `72` herds, `192` creatures, real ground): `no-eco = 160.50 us` -> `with-eco = 428.04 us` (exceeds `0.40 ms` real frame budget; `flat + no-eco = 72.29 us` vs `flat + with-eco = 386.56 us`).
- Bundled V8 CPU profile: `scoreEcologyCell` 16.0% + `steerResidentHerdsSeasonalAndBeckon` 11.6% + `advanceHerdsInPlace` 2.9% + `floorMod` 2.2% + `sampleEcologyGradientInto` 1.9% = `34.6%`.
- Cell crossing `reloadLocalHerds`: `9× placeFaunaCell` = `4.3–7.8 ms` SSR (`33.6 KiB` heap/call).
- HeapProfiler (3k stationary ticks): `hashSeedU32(ring.seed)` `BigInt` allocations 9.2% (`31.5 KiB`) + `Math.hypot` 13.7% (`46.8 KiB`).

## Implementation

- **`packages/sim/src/fauna/herd-wasm/herd-kernel.wat`** (`3,780 B` compiled `.wasm`, `<= 4,096 B`, `0` imports, static 1-page `64 KiB` memory, built/verified by `build.ts` + embedded Base64 in `bytes.ts`):
  - `advanceHerds(hCount, spCount)`: decays `fleeTimerS`, integrates deterministic herd drift (`$det_trig` Cody-Waite `sin`/`cos` matching `fauna/det-trig.ts` `0-ULP`), wraps/normalizes `(anchorTs0, anchorS)` into `[0, 64)`, and bounces off `±(halfWidthM - 8)` rim walls (`$wrap_pi`).
  - `mapEcoCells(hCount)`: interns each active herd's 4 ecology gradient sample cells `(cPlus, row)`, `(cMinus, row)`, `(col, rPlus)`, `(col, rMinus)` via an open-chained 256-bucket hash table into `U <= 288` unique `(col, row)` cell IDs, reducing redundant multi-species `ECOLOGY_Q_MAX` sums from `288 * ecoSpCount` to `O(U * ecoSpCount)` before `steerHerds`.
  - `steerHerds(hCount, spCount, hasEco)`: executes beckon standoff steering (`$delta_pos_s`, `$det_hypot2`, `$det_atan2`), seasonal azimuth + species/ring seed routing, pre-reduced ecology biomass/damage gradients (`$score_eco_idx`), thermal/moisture comfort, precomputed wind/storm/wetness & terminator activity multipliers (including `'continuous'` = `1.0`), O'Neill Option-B glass-strip seam checks (`$is_optb_win`), smoothed heading wrap, and anchored differential speed step (`$try_step_anchor`).
- **`packages/sim/src/fauna/herd-wasm/runtime.ts`**: zero-import synchronous `WebAssembly.Module` instantiation with `atob`/`Buffer`-free `decodeHerdWasmBase64`, pre-allocated typed array views + cached slice subarrays (`0` steady-state allocations), catalog/ring-seed caching, transparent pure-TS fallback (`setFaunaHerdWasmDisabledForTest` test hook), and `NaN`/out-of-range `ts0` safety.
- **`packages/sim/src/fauna/det-trig.ts`**: added `faunaHypot2` (`$det_hypot2`) and `faunaWrapAnglePi` (`$wrap_pi`) shared bit-for-bit across `steering.ts` and `state.ts`.
- **`packages/sim/src/fauna/steering.ts`**: exported `advanceHerdsInPlace` (WASM) + `advanceHerdsInPlaceTs` (`0-ULP` TS reference), removing duplicate `wrapAnglePi`.
- **`packages/sim/src/fauna/state.ts`**: wired `steerHerds` WASM into `steerResidentHerdsSeasonalAndBeckon` + `steerResidentHerdsSeasonalAndBeckonTs`, cached per-ring `hashSeedU32` results (`syncRingSeedCache`, eliminating per-tick `BigInt` allocations), replaced `Math.hypot` with `faunaHypot2`, and added a zero-allocation 9-slot sliding `HerdTile` cache in `reloadLocalHerds` when `!rt.ecology` (reusing `6/9` unchanged cells on 1-cell drifts).
- **`packages/sim/src/fauna/herd-wasm/wasm.test.ts`**: module size/zero-import/Base64 tests, `0-ULP` (`BigUint64Array`/`Uint32Array`) bit-exact differential tests for `advanceHerds`, `steerHerds`, `stepFauna` (ecology, Option-B glass, weather/wind/storm/mist, terminator, `beckon`, `scatter`, rim bounce, `1e307`, `NaN`, interleaved two-world isolation, 1-cell cache coherence), and `@arcward/perfkit` `measureBudget` (`Rule 9` `4.0 ms` cap).

## Verification & Measurements

- **WASM build & check:** `node packages/sim/src/fauna/herd-wasm/build.ts --check` -> `herd-kernel.wasm: 3780 bytes (<= 4096, 0 imports)`, `bytes.ts` & `.wasm` match `herd-kernel.wat`.
- **Fauna package Node suite (`5` files, `32/32` passed):**
  - `@arcward/perfkit` `measureBudget`: `[sim-fauna-herd-wasm] stepFauna(great+ecology): wasm=0.0320 ms/tick vs ts=0.2766 ms/tick (8.64x, factor=1.24)` (`0.032 ms` << `0.40 ms` real budget).
  - `[sim-fauna-migration] creatures=192 tick=0.0348 ms (norm 0.0344 ms)`.
  - `[sim-fauna-wasm] stepCreatures(192): wasm=0.0338 ms/tick vs ts=0.1122 ms/tick (3.32x)`.
  - `[sim-fauna] creatures=118 tick=0.1978 ms`.
- **Vite SSR isolated microbenchmarks (`72` herds, `2,000` ticks after warmup):**
  - `steer with-eco`: WASM `11.02 us/call` vs TS `267.35 us/call` (**`24.26x` faster**).
  - `steer no-eco`: WASM `3.40 us/call` vs TS `14.91 us/call` (**`4.39x` faster**).
  - `advanceHerds`: WASM `1.25 us/call` vs TS `6.17 us/call` (**`4.94x` faster**).
- **Vite SSR `stepFauna` steady & cross-cell benchmarks (`great`, `2,000` ticks / `50` crossings):**
  - `great stationary with-eco`: WASM **`67.08 us/tick`** vs TS-herd `334.48 us/tick` (**`4.99x` faster**; well under `400 us` budget).
  - `great stationary no-eco`: WASM **`77.10 us/tick`** vs TS-herd `96.42 us/tick` (**`1.25x` faster**).
  - `1-cell cross-boundary stepFauna(no-eco, cached 6/9)`: **`0.573 ms/crossing`** (down from baseline `4.3–7.8 ms`).
