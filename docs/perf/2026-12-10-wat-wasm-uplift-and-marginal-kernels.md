# Hand-Written WAT/WASM in Arcward: 136-Module Audit, Marginal-Kernel Root Causes, and Feedback for the WebAssembly Team

- **Date:** 2026-12-10
- **Repo snapshot:** `origin/main` @ `f5c9aec5b`
- **Measurement runtime:** Node `v25.3.0`, V8 `14.1.146.11-node.14`, macOS `arm64` (Apple M4 Pro), `wat2wasm` `1.0.42`
- **Scope:** Full static audit of all **136** checked-in `.wat`/`.wasm` modules, live decomposition of five marginal (`0.64x–1.3x`) kernels, three compiled `.wat` optimization prototypes, and concrete takeaways for WebAssembly / V8 engineers.

---

## 1. Executive Summary

Arcward is a browser-native WebGPU planetary ringworld engine built with TypeScript, Web Workers, AudioWorklets, and zero native CI compilers. To keep deterministic physics, procedural worldgen, and 128-frame audio synthesis fast across V8, SpiderMonkey, and JavaScriptCore without introducing Rust or Emscripten into the build, we wrote **136** WebAssembly Text Format (`.wat`) kernels compiled locally via `wat2wasm`, committed beside their `.wasm` binaries and pure-TS fallbacks (`docs/decisions/2026-12-09-wat-wasm-for-hot-algorithms.md`).

Across the fleet:

- **Footprint:** `136` `.wat`/`.wasm` pairs totaling **`390,261 B` (`381.1 KiB`)** raw, **`207.5 KiB`** individually gzipped, or **`151.6 KiB`** concatenated gzip. Every binary is strictly **`<= 4,096 B`** (`min = 230 B`, `p50 = 3,032 B`, `p90 = 4,052 B`, `max = 4,093 B`) so synchronous `new WebAssembly.Module(bytes)` works on main threads, Web Workers, and AudioWorklets without making package APIs async. Compiling all `136` modules synchronously takes **`7.81 ms`** total (`0.057 ms/module` average) on M4 Pro.
- **Top speedups over TypeScript:** `51.6x` on archipelago terrain tiles, `45.2x` on `65×65` SIMD fractal noise tiles, `38.3x` on edited-column volume heights, `30.3x` on `16×16` nested water sub-lattices, `29.5x` on 600-tick craft trajectories, `22.0x` on overview row chunks, `18.0x` on base terrain tiles, and `11.0x` on 4-slot stereo footsteps AudioWorklet synthesis.
- **Why five kernels measured only `0.64x–1.3x`:** None of the five marginal cases reflect a hard ceiling where V8 TurboFan simply matches WebAssembly on numeric throughput. Live decomposition on V8 14.1 traced every case to one of five concrete causes:
  1. **WASM-vs-WASM benchmark illusions (`worldgen/volume` `ray60`/`rayUnt40`, `worldgen/fauna` `placeFaunaCell`):** Disabling the outer kernel silently fell back to `evalBaseHeightNormalised()` (`packages/worldgen/src/terrain/layers.ts:249`), which still executes `terrain/wasm/scalar-kernel.wasm`. Measured against true pure TypeScript (`evalBaseHeightNormalisedTs`), those kernels actually run **`7.3x–10.5x` faster**, and moving the ray-march loop inside WASM (`volume-ray-march.wasm`, `915 B`, 0-ULP parity) pushed `40` ground rays to **`13.09x`** over pure TS.
  2. **Unported JS tails (Amdahl's Law) & speculative batch waste (`worldgen/water`, `worldgen/fauna`, `sim/presence`, `sim/fauna`):** `water-ground-kernel.wasm` is **`15.13x`** faster standalone on `64×64` grids, yet `buildTree` originally measured `0.95x–1.23x` until `flood-kernel.wasm` (`#2335`) ported the priority-flood loop (`-> 2.56x–3.59x`, `buildSubLattice -> 30.27x`). Similarly, JS `carvePoint()` takes `61%` of `placeFaunaCell` (`35.2 us`), and JS string-key `Map` aggregation + object sorting takes `97%` of `clusterPresenceBeacons(1024)`.
  3. **Unprimed lazy-import JS trampoline bug (`climate/wasm/index.ts:160`):** Passing `@arcward/detmath`'s lazy `dexp` binding to `new WebAssembly.Instance` before calling `dexp(0)` permanently pins `env.dexp` to a JS arrow closure (`12.88 ns/call` vs `4.17 ns/call` primed WASM-to-WASM vs `3.15 ns/call` inlined WAT polynomial). Adding one priming line (`dexp(0)`) accelerates `climate-kernel.wasm` `marchAndBlurGrid(256×128)` by **`1.33x`** (`0.825 ms -> 0.622 ms`).
  4. **Per-step scalar boundary crossings & wrapper guards (`volume/raycast.ts`):** `40` terrain rays crossed JS-to-WASM **`14,146` times** (`353.6` calls/ray), paying `syncBaseContext`, `resolveNonDefaultGenerator`, `try/catch`, and `carvePoint` on every step.
  5. **Near-zero `v128` SIMD adoption (`4/136` modules = `2.9%`):** Adding `f64x2` `v128` SIMD to `sim/presence` `batchOffsetsAndChords(2048)` (`714 B` binary, `5.97e-16` max relative error) cut WASM runtime from `8.53 us` to **`4.82 us`** (**`1.77x`** faster than scalar WASM, **`6.73x`** faster than median TS).

The sharpest takeaway for the WebAssembly team is structural: the **`4,096 B` synchronous `WebAssembly.Module` cap** pushed us to split a `381 KiB` numeric engine into **136 separate modules owning `134` independent `WebAssembly.Memory` instances** (`511` initial 64 KiB pages = `31.9 MiB` committed, `84` without a `max` bound). On 64-bit V8 trap-handler builds, each independent memory reserves a multi-gigabyte virtual address guard region, which already caused real worker `RangeError: Cannot allocate Wasm memory` OOMs (`#3686`) before we added OOM fallbacks.

---

## 2. Fleet Audit Across All 136 Modules (`origin/main@f5c9aec5b`)

Every module under `packages/` is statically checked by `tools/check/src/wasm-budget.ts`: valid `\0asm` v1 binary, sibling `.wat` source, `<= 4,096 B`, and zero imports outside a frozen 10-entry legacy allowlist (`2` sibling WASM-to-WASM links + `8` `worldgen` math imports).

### 2.1 Breakdown by Package

| Package | `.wasm` Modules | Raw Bytes | Zero Imports | Math / Sibling Imports | `v128` SIMD | Initial Memory Pages (64 KiB) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `packages/worldgen` | 49 | 155,402 B (151.8 KiB) | 41 | 8 (`env.dsin`/`dcos`/`dexp`) | 0 | 258 |
| `packages/audio` | 31 | 81,667 B (79.8 KiB) | 31 | 0 | 0 | 33 |
| `packages/render` | 25 | 67,116 B (65.5 KiB) | 25 | 0 | 2 | 162 |
| `packages/sim` | 22 | 61,616 B (60.2 KiB) | 22 | 0 | 0 | 35 |
| `packages/detmath` | 4 | 10,343 B (10.1 KiB) | 3 | 1 (`rem.mem`, `rem.rempio2`) | 0 | 8 |
| `packages/noise` | 3 | 9,530 B (9.3 KiB) | 2 | 1 (`base.*`) | 2 | 11 |
| `packages/light` | 1 | 4,052 B (4.0 KiB) | 1 | 0 | 0 | 2 |
| `demos/terminator-weather-lab` | 1 | 535 B (0.5 KiB) | 1 | 0 | 0 | 2 |
| **Total** | **136** | **390,261 B (381.1 KiB)** | **126** | **10** | **4 (2.9%)** | **511 (31.9 MiB)** |

Key structural facts from the static scan:

- **Bundle size is modest:** `381.1 KiB` raw (`207.5 KiB` individually gzipped; `151.6 KiB` concatenated gzip — the `55.9 KiB` gap is repeated xxHash32/noise/LEB128 boilerplate duplicated across sub-4 KiB splits).
- **Hard 4 KiB ceiling visibly shapes module sizes:** `p90 = 4,052 B` and `max = 4,093 B` (`noise-warp.wat`, `life-pass2-kernel.wat`). Seventeen modules sit within `100 B` of `4,096 B`.
- **Private memory proliferation:** `134` of `136` modules declare their own `(memory ...)`: `84` unbounded (no `max` page limit) and `50` bounded. Only `2` modules import a shared sibling memory (`detmath-trig.wat` and `noise-tile.wat`).
- **Only 4 modules use `v128` SIMD:** `packages/noise/wasm/noise-tile.wat`, `packages/noise/wasm/noise-warp.wat`, `packages/render/src/atmosphere-hifi/wasm/luts-kernel.wat`, and `packages/render/src/shadows/wasm/cascades-kernel.wat`.

### 2.2 Headline Winners (Verified TS-vs-WASM Speedups)

| Kernel / Path | Size (B) | Imports / SIMD | Measured Speedup vs Pure TS | Source |
| --- | ---: | --- | ---: | --- |
| `worldgen/generators/archipelago-wasm` (`L0` tile) | 3,991 | 0 / scalar | **`51.6x`** (`0.340 ms` vs `17.509 ms`) | `docs/log/2026-12-09-perf-wasm-worldgen-archipelago-kernel.md` |
| `noise/wasm/noise-tile` (`fbm2Tile 65×65`) | 1,986 | 5 sibling / `v128` | **`45.2x`** (`0.071 ms` vs `3.192 ms`) | `docs/log/2026-12-09-wasm-kernel-inventory-and-benchmarks.md` |
| `worldgen/volume` (`height100`, edited column) | 2,261 | 0 / scalar | **`38.3x`** (`0.09 ms` vs `3.37 ms`) | Live run `volume/wasm.test.ts` on `f5c9aec5b` |
| `worldgen/water/fine` (`buildSubLattice 16×16`) | 3,631 | 0 / scalar | **`30.3x`** (`0.089 ms` vs `2.679 ms`) | Live run `water/wasm.test.ts` on `f5c9aec5b` |
| `sim/craft` (`stepCraftTrajectory` 600 ticks) | 3,715 | 0 / scalar | **`29.5x`** (`0.020 ms` vs `0.595 ms`) | `docs/log/2026-12-09-sim-craft-wasm.md` |
| `noise/wasm/noise-warp` (`warp2Tile 65×65`) | 4,093 | 0 / `v128` | **`27.8x`** (`0.380 ms` vs `10.562 ms`) | `docs/log/2026-12-09-perf-wasm-noise-warp-kernel.md` |
| `worldgen/generators/mangrove-deltas-wasm` | 3,832 | 0 / scalar | **`24.6x`** (`0.231 ms` vs `5.679 ms`) | `docs/log/2026-12-10-perf-wasm-worldgen-mangrove-deltas-kernel.md` |
| `worldgen/overview` (`fillOverviewRowChunk` tuned) | 2,778 | 0 / scalar | **`22.0x`** (`18.15 ms` vs `398.85 ms`) | `docs/log/2026-12-09-wasm-kernel-inventory-and-benchmarks.md` |
| `worldgen/terrain` (`fillTileBaseHeights` small) | 3,908 | 1 `dsin` / scalar | **`18.0x`** (`0.826 ms` vs `14.857 ms`) | `docs/log/2026-12-09-wasm-kernel-inventory-and-benchmarks.md` |
| `audio/footsteps` (128-frame 4-slot stereo) | 1,761 | 0 / scalar | **`11.0x`** (`0.0134 ms` vs `0.1463 ms`) | `docs/log/2026-12-09-audio-footsteps-voice-wasm.md` |

### 2.3 Why the Winners Won

The `10x–52x` kernels share four traits:

1. **Coarse-grained SoA batching across a single boundary call:** One `fillTileBaseHeights` (`65×65 = 4,225` samples), `stepCraftTrajectory` (`600` ticks), or `renderBlock` (`128` audio frames × 4 voices) call amortizes boundary overhead to `< 0.5%` of runtime.
2. **Dense 32-bit integer hashing + unboxed float arithmetic:** Procedural terrain and noise run thousands of xxHash32 bit-mixes (`imul`, rotates, masks) interleaved with `f64`/`f32` interpolation. In JS, `| 0` / `>>> 0` / `Math.imul` and megamorphic context lookups still lose heavily to straight-line WAT `i32`/`f64` instructions and explicit register-like locals.
3. **Zero heap allocation inside AudioWorklets:** All 31 `@arcward/audio` kernels operate on pre-allocated linear-memory voice tables and scratch buffers, eliminating minor-GC audio glitches while beating TS by `2x–11x`.
4. **Cross-engine bit-exact determinism:** Because `@arcward/detmath` implements `fdlibm` in WAT (and zero-import kernels inline fixed-coefficient polynomials), terrain, water networks, and replay physics match to 0 ULP across V8, SpiderMonkey, and JSC without relying on platform `libm`.

---

## 3. Root-Cause Deep Dive: Why Five Kernels Were Marginal (`0.64x–1.3x`)

We re-ran all five marginal suites directly on `origin/main@f5c9aec5b` and then instrumented each one with interleaved ABBA decomposition benchmarks to split wall time into pure WASM compute, marshaling, host imports, and unported JS tails.

### 3.1 `worldgen/volume` (`ray60` `0.64x`, `rayUnt40` `0.92x` in test -> actually `4.86x–13.09x` vs pure TS)

In `packages/worldgen/src/volume/wasm.test.ts`, `fill34x8` (`20.29x`), `height100` (`38.30x`), and `col8cold` (`7.15x`) fly, yet `ray60` (`0.64x`, `1.59 ms` vs `1.02 ms`) and `rayUnt40` (`0.92x`, `7.87 ms` vs `7.28 ms`) appeared *slower* than TypeScript.

Inspection of `packages/worldgen/src/volume/wasm/runtime.ts:481-493` and `packages/worldgen/src/terrain/layers.ts:242-252` exposed two compounding causes:

1. **WASM-vs-WASM benchmark illusion:** When `setForceVolumeTsFallback(true)` disables `volume/base-kernel.wasm`, `evalHeightNormalisedFast()` falls back to `evalBaseHeightNormalised()`, which immediately dispatches to **`terrain/wasm/scalar-kernel.wasm`** (`layers.ts:249`). The "TS" baseline was still executing WASM on every ray step.
2. **`353.6` JS-to-WASM crossings per ray + unported JS `carvePoint`:** Across the `40` untouched 400 m rays (`rayUnt40`), `raycastGroundSegmentFast` (`packages/worldgen/src/volume/raycast.ts:110-214`) invokes `groundClearanceAtT()` **`14,146` times** (`353.6` steps/ray). Every single step crosses into JS to run `resolveNonDefaultGenerator(ctx.spec)`, `getBaseRuntime()`, `syncBaseContext()`, six `Number.isFinite`/`isInteger` guards, a `try/catch`, one scalar `evalBaseAt()`, and then JS `carvePoint()`.

Interleaved ABBA measurement across `40` rays (`14,146` height evaluations, median of 7 rounds):

| Path (`40` rays, `14,146` base evals) | Median Time | Speedup vs Pure TS | Speedup vs Current Wrapper (C) |
| --- | ---: | ---: | ---: |
| (A) True pure-TS base raycast (`evalBaseHeightNormalisedTs`, 0 WASM) | `36.865 ms` | `1.00x` | `0.11x` |
| (B) JS ray loop -> `terrain/scalar-kernel.wasm` | `3.537 ms` | `10.42x` | `1.15x` |
| (C) JS ray loop -> `volume/base-kernel.wasm` via `evalBaseHeightWasm` | `4.082 ms` | `9.03x` | `1.00x` |
| (D) JS ray loop -> raw `baseExp.evalBaseAt` (bypassing wrapper guards) | `3.511 ms` | `10.50x` | `1.16x` |
| **(E) Prototype #2: In-WASM ray-marcher (`volume-ray-march.wasm`, 1 call/ray)** | **`2.816 ms`** | **`13.09x`** | **`1.45x`** |
| (F) Full `raycastVolume()` (`volume/base-kernel` + JS `carvePoint` × 14,146) | `7.582 ms` | `4.86x` | `0.54x` |
| (G) Full `raycastVolume()` ("TS fallback" = `scalar-kernel` + JS `carvePoint`) | `10.173 ms` | `3.62x` | `0.40x` |

Comparing (C) vs (D) shows `evalBaseHeightWasm`'s per-point JS guard/try-catch wrapper adds `0.571 ms` (`+16%`) over `14,146` calls. Comparing (D) vs (E) shows moving the Lipschitz march + 28-step bisection loop inside a `915 B` sibling module linked directly to `base-kernel.wasm` (0-ULP parity across all 40 rays, `maxDiff = 0.00e+0`) cuts another `0.695 ms` (`1.25x` over raw JS loop, `1.45x` over the wrapper). Comparing (C) vs (F) shows JS `carvePoint()` consumes `3.50 ms` (**`46.2%`** of `raycastVolume()`), which is the next obvious piece to batch or skip on dry-province bounding intervals.

### 3.2 `worldgen/fauna` (`placeFaunaCell` `1.04x` in test -> actually `7.31x–9.96x` on base heights, `0.81x` vs `scalar-kernel` due to speculative waste)

`packages/worldgen/src/fauna/wasm/wasm.test.ts` reported `1.04x` (`0.1612 ms` vs `0.1680 ms`), and our 32-cell interleaved run measured `fauna-place-kernel.wasm` at **`57.6 us/cell`** vs **`46.6 us/cell`** (`0.81x`, net slower!) when disabled.

Decomposition on `16` candidates (`48` triplet points: center + `s + 2 m` + `u + 2 m`):

| Stage (`48` candidate/slope points) | Median Time | vs True Pure TS | Share / Mechanism |
| --- | ---: | ---: | --- |
| True pure-TS `evalBaseHeightNormalisedTs` (0 WASM) | `157.16 us` | `1.00x` | Real non-WASM baseline |
| `terrain/scalar-kernel.wasm` (48 scalar calls) | `18.29 us` | `8.59x` | What `setFaunaWasmDisabled(true)` actually ran! |
| `fauna-place-kernel.wasm` batch ONLY (no JS marshal) | `15.78 us` | `9.96x` | Only `2.51 us` faster than `scalar-kernel` |
| `fauna-place-kernel.wasm` + `fillFaunaWasmTriplet(16)` | `21.49 us` | `7.31x` | **`5.71 us` (`26.6%`) burned in JS marshaling!** |
| JS `carvePoint` × 48 (unported tail) | `35.22 us` | — | **`61%` of end-to-end `placeFaunaCell` (`57.6 us`)** |

Four distinct bugs/inefficiencies stacked up here:

1. **Same WASM-vs-WASM illusion:** `setFaunaWasmDisabled(true)` falls back to `groundAndWaterAt`/`heightAt` -> `terrain/scalar-kernel.wasm` (`18.29 us`), hiding an actual `7.3x–10.0x` speedup over pure TS (`157.16 us`).
2. **JS marshaling (`fillFaunaWasmTriplet`, `5.71 us`) erases the batching gain (`2.51 us`):** `packages/worldgen/src/fauna/wasm/runtime.ts:253-362` runs `floorMod`, `evalBuilderRowTerms` (calling `dsin` in JS), `evalRimScale`, and 24 TypedArray writes per candidate in JS before calling WASM, making `fillTriplet + batch` (`21.49 us`) slower than calling `scalar-kernel.wasm` 48 times (`18.29 us`).
3. **Speculative wasted work on non-land cells (`place.ts:377-390` vs `437-465`):** The WASM path eagerly evaluates all `3 × candCount` points (center + 2 slope probes) *before* checking `isDryLand`. On ocean or inland-water candidates, 2/3 of the batch is thrown away; the `scalar-kernel.wasm` path only computes slope probes lazily inside `if (isDryLand)`. That flips end-to-end `placeFaunaCell` to `0.81x` on mixed ocean/land cells.
4. **Unported `carvePoint` (`35.22 us`) dominates end-to-end runtime (`61%`).**

**Actionable fix:** Either pass raw `(ts0, localS, worldU)` into WASM and run two tiny passes (Pass 1: `<= 16` centers; Pass 2: slope probes only for dry-land winners), or delete redundant `fauna-place-kernel.wasm` (`3,164 B` + 1 private `WebAssembly.Memory`) and rely on `terrain/scalar-kernel.wasm` until `carvePoint` is ported.

### 3.3 `worldgen/water` (`water-ground-kernel.wasm`: `0.95x–1.23x` in earlier ledger -> `15.13x` standalone, `2.56x–3.59x` & `30.27x` today)

In the earlier `70`-module ledger (`docs/log/2026-12-09-wasm-kernel-inventory-and-benchmarks.md`), `buildTree` with `water-ground-kernel.wasm` measured only `1.20x–1.23x` on `tuned`/`small` and `0.95x` on `great`.

Standalone measurement on a `64×64` (`4,096`-cell, `oct=6`) water lattice proves the ground kernel itself was never slow:

| Path (`64×64 = 4,096` cells, `oct=6`) | Median Time | vs True Pure TS |
| --- | ---: | ---: |
| True pure-TS `evalBaseHeightNormalisedTs` (0 WASM) | `7.694 ms` | `1.00x` |
| `terrain/scalar-kernel.wasm` (4,096 scalar calls) | `1.151 ms` | `6.69x` |
| `water-ground-kernel.wasm` (`fillWaterBaseGridWasm`) | **`0.509 ms`** | **`15.13x`** (`2.26x` vs scalar WASM) |

Why did `buildTree` originally report `0.95x–1.23x`? **Textbook Amdahl's Law**, compounded by `buildTreeTs` using `scalar-kernel.wasm`: ground elevation was only ~20% of `buildTree`, while ~80% lived in JS priority-flood heap operations, lake merging, and flow accumulation.

This case already has a **shipped before-and-after proof on `origin/main`**: after `water/network/wasm/flood-kernel.wasm` (`3,322 B`, `#2335`) and `water/fine/wasm/fine-kernel.wasm` (`3,631 B`) ported the priority-flood and drainage loops into WASM, live `packages/worldgen/src/water/wasm.test.ts` on `f5c9aec5b` now measures:
- `buildTree (tuned)`: `6.21 ms -> 1.95 ms` (**`3.18x`**)
- `buildTree (small)`: `5.19 ms -> 2.03 ms` (**`2.56x`**)
- `buildTree (great)`: `3.10 ms -> 0.86 ms` (**`3.59x`**)
- `buildSubLattice (tuned 16×16)`: `2.679 ms -> 0.089 ms` (**`30.27x`**)

### 3.4 `sim/presence` (`batchOffsetsAndChords` `1.77x`, `projectAndPartitionGroups` `1.45x`, `clusterPresenceBeacons` `0.82x`)

Live `packages/sim/src/presence/wasm/wasm.test.ts` on `f5c9aec5b` confirms the exact split:
- `batchOffsetsAndChords(2048)`: `0.0395 ms` WASM vs `0.0701 ms` TS (**`1.77x`**)
- `projectAndPartitionGroups(2048)`: `0.0150 ms` WASM vs `0.0217 ms` TS (**`1.45x`**)
- `clusterPresenceBeacons(1024)`: `0.3196 ms` WASM vs `0.2607 ms` TS (**`0.82x`** — slower!)

Why `clusterPresenceBeacons(1024)` regresses to `0.82x`:
1. **Extreme Amdahl's Law (`~2.3%` WASM slice):** For `1,024` heartbeats, `projectAndPartitionGroups(1024)` takes only `~7.5 us` out of `260–320 us`. The remaining **`~97.5%`** is pure JS (`sector` string-key `Map` aggregation, `Array.prototype.sort`, greedy angular cluster merging, and output object allocation).
2. **8-to-10 TypedArray `.subarray().set()` marshaling copies (`packages/sim/src/presence/wasm/index.ts:388-431`):** Every call allocates 8–10 `subarray()` descriptor objects and runs `ensureBytes` + `refreshViews` + `try/catch` to shuttle `10` tiny arrays across the boundary for a ~10-FLOP-per-item loop. Calling `projectAndPartitionGroupsWasm` inside `clusterPresenceBeacons` costs more in wrapper/copy/GC churn than the `~3 us` compute savings.
3. **Untapped `f64x2` `v128` SIMD:** `presence-kernel.wat` runs a scalar `f64` loop over contiguous `Float64Array`s.

**Prototype #1 (`presence-simd.wat`, `714 B` binary, `f64x2` SIMD, max relative chord error `5.97e-16`, `maxPhiErr = 0.0`):**

Interleaved pure-Node benchmark (`N = 2,048`, 500 calls/round × 11 rounds):

| Variant (`batchOffsetsAndChords(2048)`) | Median | Quiet-Core Min | vs Median TS | vs Quiet TS |
| --- | ---: | ---: | ---: | ---: |
| TS pure JS (`Math.sin` + `Math.sqrt`) | `32.43 us` | `12.94 us` | `1.00x` | `1.00x` |
| Current scalar WASM + 4 `.set()` copies (64 KiB) | `9.34 us` | `8.98 us` | `3.47x` | `1.44x` |
| Scalar WASM zero-copy (WASM-resident SoA) | `8.53 us` | `8.50 us` | `3.80x` | `1.52x` |
| `f64x2` SIMD WASM + 4 `.set()` copies | `5.55 us` | `5.50 us` | `5.85x` | `2.35x` |
| **`f64x2` SIMD WASM zero-copy (WASM-resident SoA)** | **`4.82 us`** | **`4.81 us`** | **`6.73x`** | **`2.69x`** |
| *Isolated 4 `.set()` copies only (64 KiB)* | *`1.15 us`* | *`1.05 us`* | — | — |

Two lessons jump straight out of those numbers:
- **`f64x2` SIMD gives a clean `1.77x` speedup over scalar WASM** (`8.53 -> 4.82 us`, close to the theoretical `2.0x` ceiling for 2-wide `f64x2`!), and unlike TS (`12.94 us` min vs `32.43 us` median due to JIT/GC jitter), WASM variance is near zero (`4.81` vs `4.82 us`).
- **Once compute drops to `4.8 us`, copying 64 KiB across the boundary (`1.15 us`) becomes `19%` of total runtime.** Backing high-frequency SoA buffers directly with WASM linear-memory views removes that tax completely — and for `clusterPresenceBeacons`, the right move is to raise `WASM_CLUSTER_THRESHOLD` (or skip WASM inside the `Map`/string-dominated clustering path altogether unless integer sector IDs replace string keys).

### 3.5 `sim/fauna` (`fauna-kernel.wasm`: `1.12x` in ledger, `1.23x–1.49x` clean ABBA)

In clean interleaved ABBA (`192` dense creatures, `100` identical ticks/round × 9 rounds, fresh snapshot per round so flocks don't drift apart across variants):

| Component (`stepCreatures(192)`, per tick) | Median | Quiet-Core Min | Share of WASM Total |
| --- | ---: | ---: | ---: |
| End-to-end TS (`stepCreaturesInPlaceTs`) | `132.95 us` | `106.61 us` | — |
| End-to-end WASM (`stepCreaturesInPlace`) | `89.51 us` | `86.75 us` | `100%` (`1.49x` med / `1.23x` min) |
| `kernel.run()` (12-array `.set()` marshal + WASM `stepFaunaSteering`) | `67.88 us` | `62.47 us` | **`75.8%`** (`marshal` alone = `0.24 us`) |
| Unported JS tail (`advanceHerdsInPlace` + `steering.ts:424-577`) | `21.63 us` | `24.28 us` | **`24.2%`** |

Note also a subtle benchmark pitfall in `packages/sim/src/fauna/wasm/wasm.test.ts`: running WASM and TS sequentially on mutating state without interleaving lets CPU bursts skew single-shot runs wildly (we observed `0.18x` on a single contended run vs `1.23x–1.49x` under interleaved ABBA).

Why `fauna-kernel.wasm` itself only reaches `1.23x–1.49x` (instead of `5x+`):
1. **V8 TurboFan already compiles monomorphic typed-array pointer-chasing well:** `computeSteeringForcesTs` (`packages/sim/src/fauna/steering.ts:149-324`) uses pre-allocated `Float32Array`/`Int16Array` scratch arrays with zero allocations. Both TS and WAT walk the exact same `gridHead[bucket]` / `gridNext[j]` linked list (`~25,000` neighbor checks/tick across 8 dense flocks), so memory-latency / branch prediction dominates over ALU.
2. **Unnecessary `f32 -> f64` promotions & scalar `f64.sqrt`/`f64.div` in the inner loop (`fauna-kernel.wat:288-326`):** Every neighbor check promotes `f32` positions and velocities to `f64`, computes `d2` in `f64`, and runs scalar `f64.sqrt` + `f64.div`. Replacing the `gridNext` linked list with a contiguous counting-sort (CSR) bucket layout enables **`f32x4` SIMD** (testing 4 neighbors per instruction in native `f32`), targeting a `3x–4x` drop in the `62.5 us` kernel.
3. **Redundant work in the `24%` JS tail (`steering.ts:445-577`):** Even when `integratedInWasm === true`, JS calls `floorMod(rawTs0, tilesAround0)` and `floorMod(rawS, TILE_BASE_M)` again on values WASM already normalized (`lines 455-456`), then runs `Math.atan2(vU, vS)`, `Math.sin()`, and `floorMod(nextGait, TWO_PI)` in JS for all 192 creatures. Moving yaw/gait/vertical-conformance (when `ground === null` or using the staggered ground cache array) into WASM plus eliminating the redundant `floorMod` calls recovers most of that `21.6–24.3 us` tail.

### 3.6 Bonus Finding: The Unprimed Lazy-Import JS Trampoline Bug (`climate/wasm/index.ts:160`)

`@arcward/detmath` (`packages/detmath/src/wasm/runtime.ts:400-419`) exports ES live bindings initialized to lazy JS arrow wrappers (`lazyDsin`, `lazyDcos`, `lazyDexp`) that overwrite the binding with the raw `WebAssembly` exported function on first invocation. Seven of the eight `worldgen` modules that import `env.dsin`/`dcos` explicitly prime `dsin(0)` / `dcos(0)` before calling `new WebAssembly.Instance`.

**`packages/worldgen/src/climate/wasm/index.ts:160` forgot to prime `dexp(0)`:**
```ts
const inst = new WebAssembly.Instance(mod, { env: { dexp } }); // binds lazyDexp JS closure if first caller!
```
Once `WebAssembly.Instance` captures `lazyDexp`, the module **permanently** executes a **WASM -> JS closure -> WASM trampoline** on every `call $dexp`, even after the ES module binding updates to the raw WASM export!

We benchmarked all five call paths (interleaved, `N = 200,000` calls, 11 rounds, V8 14.1 on M4 Pro):

| Call Mechanism (`200,000` calls) | `sin(x)` Median (ns/call) | `exp(x)` Median (ns/call) | Notes |
| --- | ---: | ---: | --- |
| **WASM -> unprimed JS closure (`lazyD*`) -> WASM** | `13.58 ns` (`2.716 ms`) | `12.88 ns` (`2.576 ms`) | **2.22x–3.09x penalty** (real bug in `climate`) |
| **WASM -> WASM cross-instance (`detmath` raw export)** | `6.12 ns` (`1.224 ms`) | `4.17 ns` (`0.835 ms`) | What the 7 primed `worldgen` modules pay |
| **JS -> WASM scalar (`detmath` raw export)** | `6.53 ns` (`1.305 ms`) | `4.52 ns` (`0.904 ms`) | Only `~0.4 ns` above WASM-to-WASM! |
| **JS V8 C++ libm (`Math.sin` / `Math.exp`)** | `6.35 ns` (`1.270 ms`) | `3.14 ns` (`0.629 ms`) | Non-deterministic across engines, fast on V8 |
| **WASM zero-import inlined WAT polynomial (Proto #3)** | **`2.88 ns`** (`0.576 ms`) | **`3.15 ns`** (`0.629 ms`) | **2.13x faster (`sin`) / 1.33x faster (`exp`) than cross-instance `detmath`!** |

Testing the real `climate-kernel.wasm` `marchAndBlurGrid(256×128)` directly:
- **Unprimed JS closure (`climate/wasm/index.ts:160` as shipped when cold):** `0.825 ms` (min `0.807 ms`)
- **Primed raw WASM export (`dexp(0)` before `new WebAssembly.Instance`):** **`0.622 ms`** (min `0.611 ms`) -> **`1.33x` speedup from one line of code.**

Also note why `sim/survey/arch.ts` (`#2300`, `docs/log/2026-12-09-perf-sim-survey-survival-wasm.md`) was rightly rejected at `0.48x`: a small scalar kernel dominated by `sin`/`cos`/`atan2` that stays inside V8 C++ libm (`3.14–6.35 ns`) cannot be beaten by a non-SIMD WASM module paying JS-to-WASM marshaling for a handful of calls.

---

## 4. Prioritized Optimization Roadmap (Flipping Marginal Kernels to 3x–13x+)

| Priority | Target | Concrete Change | Effort | Proven / Expected Uplift |
| --- | --- | --- | --- | --- |
| **P0** | `packages/worldgen/src/climate/wasm/index.ts:160` | Add `dexp(0);` before `new WebAssembly.Instance(mod, { env: { dexp } })` (or inline 35-op WAT `exp`). | **XS (1 line)** | **`1.33x` proven** on `marchAndBlurGrid(256×128)` when cold (`0.825 -> 0.622 ms`); `3.09x` on `dexp` micro-loop. |
| **P1** | `packages/sim/src/presence/wasm/` | Upgrade `batchOffsetsAndChords` to `f64x2` `v128` SIMD (`714 B`), offer WASM-backed SoA views, and remove `projectAndPartitionGroupsWasm` from string-`Map`-dominated `clusterPresenceBeacons` (or gate on integer-keyed batches). | **S (1–2h)** | **`6.73x` vs median TS (`1.77x` vs scalar WASM) proven** on `batchOffsetsAndChords`; eliminates **`0.82x` regression** on `clusterPresenceBeacons`. |
| **P1** | `packages/worldgen/src/fauna/` | Fix `place.ts:377-390` speculative ocean/water slope waste (Pass 1 centers `<= 16` pts, Pass 2 dry-land slopes only, move `fillFaunaWasmTriplet` inside WAT) — or retire redundant `fauna-place-kernel.wasm` in favor of `terrain/scalar-kernel.wasm`. | **S (1–2h)** | Eliminates **`0.81x` regression** vs `scalar-kernel.wasm` and drops 1 private `WebAssembly.Memory` instance. |
| **P2** | `packages/worldgen/src/volume/` | Add sibling `volume-ray-march.wasm` (`915 B`, linked to `base-kernel.wasm`) for untouched ground ray segments, and hoist `resolveNonDefaultGenerator` + `syncBaseContext` outside the ray-march loop; fast-path dry provinces around `carvePoint`. | **M (0.5d)** | **`13.09x` vs pure TS (`1.45x` vs `evalBaseHeightWasm` wrapper) proven** on base raycast (`0.00e+0` parity); up to **`2.5x`** on full `raycastVolume` once dry `carvePoint` is skipped. |
| **P2** | `packages/sim/src/fauna/` | Replace `gridNext` linked list with CSR counting-sort buckets + `f32x4` SIMD 4-neighbor boid loop, remove redundant `floorMod` in `steering.ts:455-456`, and fold `atan2`/gait/cached-ground vertical conformance into WASM. | **M (0.5–1d)** | Expected **`3x–4x`** on `stepCreatures(192)` (`~89 us -> ~25 us/tick`). |
| **P3** | Top 8 `worldgen` `env.dsin`/`dcos` kernels + remaining scalar `audio`/`render` kernels | Replace cross-instance `env.dsin` calls on bounded terrace phases with inlined WAT Cody-Waite `sin` (`2.88 ns` vs `6.12 ns` = `2.13x`), and selectively adopt `f32x4`/`f64x2` `v128` SIMD in hot loops (`terrain`, `overview`, `water`, `audio` biquad/reverb banks). | **L (1–2d)** | **`1.5x–2.5x`** additional uplift on already-fast kernels; eliminates all remaining cross-instance `env.*` imports. |

---

## 5. Specific Takeaways & Feedback for the WebAssembly / V8 Team

Working across **136 production hand-written WAT kernels** in a multi-worker WebGPU + AudioWorklet app surfaced five concrete engine and spec observations we think the WebAssembly team will find directly useful:

### 5.1 The 4 KiB synchronous `WebAssembly.Module` cap forces extreme module & memory fragmentation
Web browsers cap synchronous `new WebAssembly.Module(bytes)` on the main thread (and effectively force the same discipline on shared libraries imported by AudioWorklets and synchronous APIs) at **`4,096 B`**. Because making low-level math/worldgen/sim helpers `async` infects hundreds of synchronous call sites, we engineered our entire 381 KiB WASM layer around `<= 4,096 B` modules.

That worked — all `136` modules compile synchronously in **`7.81 ms` total** (`57 us` average!) — **but it created an unintended pathology**:
- We had to split cohesive subsystems into **136 tiny modules**, `17` of which are packed to `4,045–4,093 B` (for example, `detmath` split into 4 modules, `noise` into 3, `volume` into 2, `water` into 4, `life` into 7).
- `134` of those `136` modules declare their own `(memory ...)` (`84` unbounded). On 64-bit V8 trap-handler architectures, each independent `WebAssembly.Memory` reserves multi-gigabyte virtual address space guard regions. In real worker sessions we hit **`RangeError: WebAssembly.Instance(): Out of memory: Cannot allocate Wasm memory for new instance`** and had to ship OOM fallback guards across the fleet (`#3686`).
- **Question / Ask for the WASM team:** Given that `136` modules (`381 KiB` total) compiled synchronously in `7.81 ms` on modern hardware (and a single `32–64 KiB` module compiles in `< 1 ms` in Liftoff), is the legacy 4 KiB synchronous limit still calibrated for today's engines, or can AudioWorklets / Workers / small bounded-memory modules get a cleaner ergonomic path (and lighter trap-handler / virtual-memory reservation for small `max <= 16` page memories so dozens of micro-kernels don't exhaust virtual address space)?

### 5.2 Cross-instance WASM-to-WASM imports still pay a noticeable tax vs same-module calls — and accidental JS wrappers silently double/triple it
On V8 14.1 (ARM64):
- Same-module inlined WAT `sin` ran in **`2.88 ns/call`** (`exp`: **`3.15 ns/call`**).
- Cross-instance WASM-to-WASM `call $dsin` (calling `detmath-trig.wasm`, which itself calls `detmath-rempio2.wasm`) took **`6.12 ns/call`** (`dexp`: **`4.17 ns/call`**) — **`2.13x` slower** for `sin`, almost identical to calling WASM from JS (`6.53 ns/call`)!
- Worse, an accidental JS wrapper closure in the import object (which is easy to create when using ES live bindings for lazy initialization, as happened in `climate/wasm/index.ts:160`) silently jumped the cost to **`13.58 ns/call`** (`sin`) and **`12.88 ns/call`** (`exp`) — a **`2.22x–3.09x`** penalty with zero DevTools warning.
- **Observation for V8 / DevTools:** A lightweight DevTools / profiler warning (or trace event) when a hot WASM import resolves to a JS trampoline rather than a direct WASM export, plus cross-instance inlining (or a way to link small sibling modules into one compilation unit), would eliminate both the silent footgun and the `~1–3 ns` cross-instance call wall forced by the 4 KiB split.

### 5.3 `f64x2` / `f32x4` `v128` SIMD is massively underused yet delivers instant, low-jitter wins
Only **`4/136` (`2.9%`)** of our kernels use `v128` SIMD, largely because hand-writing `v128` WAT is verbose and branchless masking (`v128.bitselect`) takes care. Yet our `714 B` `f64x2` prototype for `sim/presence` delivered **`1.77x`** over scalar WASM (`8.53 -> 4.82 us`) and **`6.73x`** over median JS (`32.43 -> 4.82 us`) with near-zero run-to-run jitter (`4.81` min vs `4.82` median). And `relaxed-simd` (`f64x2.relaxed_madd` / `f32x4.relaxed_madd` FMA) would compress Horner polynomials like `sinHalfPi` and `exp` by another ~30–40% in both code size (critical under the 4 KiB cap!) and latency — though we must preserve cross-engine determinism where bit-exactness is required (our deterministic physics/worldgen paths cannot accept differing FMA rounding across CPUs, whereas audio DSP and visual particles can).

### 5.4 Zero-copy boundary discipline matters as soon as compute drops below ~10 microseconds
On `batchOffsetsAndChords(2048)`, copying 64 KiB of `Float64Array`s via four `.set()` calls cost **`1.05–1.15 us`**. Against scalar JS (`32 us`), `1.1 us` looks negligible; against `f64x2` SIMD WASM (`4.8 us`), it is **19% of total runtime**. Worse, in `projectAndPartitionGroups` (8–10 `.subarray().set()` calls) and `worldgen/fauna` (`fillFaunaWasmTriplet` doing JS pre-math), marshaling completely erased the WASM win. The clean pattern for small hot kernels is **WASM-owned persistent SoA arenas** (exposing typed-array views over `exports.memory.buffer` directly to callers) rather than copying into scratch per call.

### 5.5 Benchmark-harness trap: layered WASM fallbacks silently produce "WASM-vs-WASM" measurements
In a codebase with `136` kernels across 8 packages, disabling one higher-level kernel (`volume/base-kernel` or `fauna-place-kernel`) frequently falls back to a lower-level helper (`evalBaseHeightNormalised`) that has its **own** WASM kernel (`terrain/scalar-kernel`). Two of our five "marginal" kernels were actually **`7.3x–10.5x`** wins over true pure TypeScript masquerading as `0.64x–1.13x` because the test toggled only the outer flag. Any multi-kernel codebase needs a global "disable all WASM" test switch to keep A/B speedup measurements honest.

---

## 6. Reproducibility

All measurements in Sections 2–3 were captured directly on `origin/main@f5c9aec5b` with:
- Existing package suites:
  - `./node_modules/.bin/vitest run --root packages/sim --project node src/fauna/wasm/wasm.test.ts src/presence/wasm/wasm.test.ts`
  - `./node_modules/.bin/vitest run --root packages/worldgen --project node src/fauna/wasm/wasm.test.ts src/water/wasm.test.ts src/volume/wasm.test.ts`
- Interleaved ABBA decomposition & compiled `.wat` prototypes (`presence-simd.wat` `714 B`, `volume-ray-march.wat` `915 B`, `trig-{import,inline}-bench.wat`, `exp-{import,inline}-bench.wat`) compiled via `/opt/homebrew/bin/wat2wasm` (`1.0.42`) and executed on Node `v25.3.0` / V8 `14.1.146.11-node.14` (Apple M4 Pro).

The 136-module fleet already proved that hand-written WAT/WASM can sustain 10x–52x speedups and zero-GC AudioWorklets inside a 381 KiB footprint; fixing the one-line `climate` import prime, retiring or batching the two redundant/speculative wrappers, moving the volume ray-march loop inside WASM, and widening `v128` SIMD adoption turns the remaining `0.64x–1.3x` outliers into clear wins as well.
