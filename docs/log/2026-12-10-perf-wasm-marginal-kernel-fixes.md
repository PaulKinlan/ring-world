# 2026-12-10 — P0/P1 WASM Marginal-Kernel Fixes (Climate, Presence SIMD, Volume Raycast, Fauna)

- **Tool / Model:** `[antigravity gemini-4-neon]` (`scale-specs` worker)
- **Branch:** `antigravity/perf-wasm-marginal-kernel-fixes`
- **Source Report:** `docs/perf/2026-12-10-wat-wasm-uplift-and-marginal-kernels.md` (PR `#4607`)

## What was done

Implemented all four P0/P1 marginal-kernel fixes identified in the WebAssembly audit (`#4607`), staying strictly within the four disjoint module scopes with zero new `.wasm` files, zero new imports, zero new `WebAssembly.Memory` instances, and 0-ULP / bit-exact parity against pure-TypeScript fallbacks:

1. **Climate (`packages/worldgen/src/climate/wasm/`):**
   - Added a 1-line `dexp(0)` prime before `new WebAssembly.Instance(mod, { env: { dexp } })` in `packages/worldgen/src/climate/wasm/index.ts` so `env.dexp` binds directly to `@arcward/detmath`'s compiled WASM export rather than permanently trapping the `lazyDexp` JS arrow closure (`1.33x` speedup on `marchAndBlurGrid(256x128)`).
   - Added a regression assertion in `packages/worldgen/src/climate/wasm/wasm.test.ts` verifying `Function.prototype.toString.call(dexp)` contains `[native code]` once climate WASM initializes.

2. **Presence (`packages/sim/src/presence/`):**
   - Upgraded `packages/sim/src/presence/wasm/presence-kernel.wat` to `f64x2` `v128` SIMD (`$sinHalfPi2`, `$fastHypot2` with exact scalar overflow/underflow fallback for magnitudes `<= 1e-150 || >= 1e150`, scalar tail for odd lengths, and pointer-increment optimization in `projectAndPartitionGroups`).
   - Rebuilt `presence-kernel.wasm` (**`1,888 B <= 4,096 B`**, `0` imports) and `bytes.ts` via `node packages/sim/src/presence/wasm/build.ts`.
   - Skipped redundant `.subarray()` wrapper allocations in `packages/sim/src/presence/wasm/index.ts` when `n === arr.length`, and raised `WASM_CLUSTER_THRESHOLD` from `512` to `2048` in `packages/sim/src/presence/cluster.ts` to eliminate the `0.82x` marshaling regression at `1024` heartbeats where JS `Map` + sort dominates.
   - Added odd-length (`n = 513`) SIMD tail parity coverage and `2100`-group end-to-end `clusterPresenceBeacons` parity coverage in `packages/sim/src/presence/wasm/wasm.test.ts`.

3. **Volume Raycast (`packages/worldgen/src/volume/`):**
   - Factored shared `$gradDot`, `$evalLocalBand`, immutable constant globals (`$z`, `$one`, `$two`, `$half`), and single-arg `$rayClearAt` inside `packages/worldgen/src/volume/wasm/base-kernel.wat`, and embedded `(func (export "raycastBaseGround") ...)` directly in the existing `base-kernel.wasm` module.
   - Rebuilt `base-kernel.wasm` (**`3,896 B <= 4,096 B`** — **12 B smaller** than the prior `3,908 B` binary while adding the entire in-WASM Lipschitz sphere-trace + 28-step bisection ray-marcher, with 0 new files/imports/memories).
   - Exported `raycastBaseGroundWasm` and `acquireSyncedBaseEval` from `packages/worldgen/src/volume/wasm/runtime.ts` and `index.ts`.
   - Wired `packages/worldgen/src/volume/raycast.ts` (`raycastGroundSegmentFast`) to hoist `gatherRegion` once per bounded non-wrapping ray, verify `carveSetCanAffectRect` (checking gullies, segment CSR buckets, and lake stencils), execute clean/uncarved rays in a single `raycastBaseGroundWasm` call (eliminating `~353` JS->WASM crossings/ray with 0-ULP parity), and use hoisted `acquireSyncedBaseEval` + `carveInSet(rayCarveSet)` when water/gullies are present.
   - Added `raycastBaseGroundWasm` guard, sea/open-ray 0-ULP parity, and `baseRay40` benchmark coverage in `packages/worldgen/src/volume/wasm.test.ts`.

4. **Fauna Placement (`packages/worldgen/src/fauna/`):**
   - Replaced speculative `candCount * 3` triplet batching in `packages/worldgen/src/fauna/place.ts` with 2-pass batching: Pass 1 evaluates only `<= 16` candidate center points (`fillFaunaWasmCenter`), classifies dry-land vs sea/inland-water sites, and Pass 2 stages and evaluates slope-probe pairs (`fillFaunaWasmSlopePair` + `compactFaunaWasmPoints`) **only** for verified dry-land sites (reusing Pass 1's `s`/`u` terms and doing zero slope work on sea/water cells).
   - Hoisted `gatherRegion` once per non-wrapping `512 m x 512 m` fauna cell (`faunaCarveSet` + `carveInSet`) instead of missing `valley.ts`'s 64 m single-block cache up to 48 times per cell.
   - Moved the `rt.lastCtx === ctx` fast-path check to the top of `ensureRingTables` in `packages/worldgen/src/fauna/wasm/runtime.ts`, kept `fillFaunaWasmTriplet` exported for existing callers/tests, and added bounds tests for `fillFaunaWasmCenter` and `fillFaunaWasmSlopePair` in `packages/worldgen/src/fauna/wasm/wasm.test.ts`.

## Measurements (before -> after)

Measured locally on Node v25.3.0 via Vitest `@arcward/perfkit` (`measureBudget`):

| Kernel / Workload | Before | After | Delta / Notes |
| --- | --- | --- | --- |
| `worldgen/climate` `dexp` binding | Trapped `lazyDexp` JS closure (`1.33x` penalty on `marchAndBlurGrid`) | Native WASM export (`[native code]`) | `great grid: 0.42 ms vs 30.70 ms (72.95x)`, `climateInto: 105.9 ns (6.34x)` |
| `sim/presence` `presence-kernel.wasm` | `1,720 B` scalar | `1,888 B` (`f64x2` `v128` SIMD) | `<= 4,096 B`, 0 imports |
| `sim/presence` `batchOffsetsAndChords(2048)` | `1.77x` (`0.0063 ms` vs `0.0112 ms`) | `3.46x` warm (`0.0032 ms` vs `0.0112 ms`; `0.0083 ms` vs `0.2053 ms` cold TS = `24.81x`) | **~2x faster** via `f64x2` SIMD |
| `sim/presence` `clusterPresenceBeacons(1024)` | `0.3196 ms` (`0.82x` regression) | `0.0457 ms` (`1.02x` vs TS `0.0467 ms`) | **`0.82x` regression eliminated** |
| `worldgen/volume` `base-kernel.wasm` | `3,908 B` (no ray-marcher) | `3,896 B` (with `raycastBaseGround`) | **-12 B smaller**, 0 new `.wasm`/imports |
| `worldgen/volume` `rayUnt40` (40 x 400 m rays) | `6.61 ms` (`~353` crossings/ray) | `5.37 ms` carved / **`1.88 ms`** pure `baseRay40` (`3.52x` faster) | 0-ULP parity across all 5 presets |
| `worldgen/volume` `ray60` (60 mixed rays) | `3.26 ms` (`1.01x` vs TS) | `3.25–3.27 ms` (`1.09x–1.45x` vs TS) | All `28/28` volume tests pass |
| `worldgen/fauna` `placeFaunaCell` (dry land) | `0.0884 ms` (`1.22x` vs TS) | `0.0655–0.0660 ms` (`1.36x–1.46x` vs TS) | **-25% wall time** on dry land; **3x fewer** WASM evals on sea cells; `golden.test.ts` exact |

## Checks run

- `node packages/sim/src/presence/wasm/build.ts --check` — PASS (`1,888 B <= 4,096 B`)
- `node packages/worldgen/src/volume/wasm/build.ts --check` — PASS (`base-kernel.wasm: 3,896 B`, `volume-kernel.wasm: 2,261 B`)
- `./node_modules/.bin/biome check` on all 49 files across touched scopes — PASS (`0` errors, `0` warnings)
- Targeted Vitest suites (`climate/wasm`, `presence`, `volume`, `fauna` including `golden.test.ts`) — PASS (`64/64` tests)
- Full `pnpm check` on final commit with latest `origin/main` merged in — recorded on PR comment.
