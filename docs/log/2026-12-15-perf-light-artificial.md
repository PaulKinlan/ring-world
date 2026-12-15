# 2026-12-15 — Eliminate redundant per-sample mask/flicker/trig recomputation in `artificialLightInto` (`#6704`)

- **Author:** `[antigravity light]`
- **Issue:** `#6704` (`Refs #5376`, `found`, `perf`, `size-S`)
- **Branch:** `antigravity/perf-light-artificial`
- **Base commit:** `690e6f632` (`origin/main`)

## Why (Design 70 — `ALGO_TS_FIRST`)

On `origin/main@690e6f632`, `artificial 5k` was the slowest benchmark in `@arcward/light` (`11.74 ms` pure-TS, `4.20 ms` WASM under Vitest `bench:logic`; `10.16–11.62 ms` TS vs `5.91–7.14 ms` WASM per `50,000` calls in plain Node):

1. `artificialLightIntoTs` called `artificialSegmentMasksInto` and `artificialFlickerInto` on every scalar sample, re-hashing `spec.seed` (`BigInt`) twice per sample and bypassing the 1-slot state cache whenever `evalArtificialStateWasm` returned `false` (pure-TS fallback and Cloudflare Workers) — recomputing the 24-segment mask loop and 4-hash flicker envelope on every single sample. Conversely, when WASM was available, `evalArtificialStateWasm` compiled `light-kernel.wasm` solely to run pure-TS cache lookup.
2. `track-sun` called `dcos(delta)` **three times** per sample (`vz`, `beam`, `tw`) and recomputed `fract(dayPhase + 0.5)` and `artificialSegmentHealth(sunSNorm, ...)` (`railHealth`) per sample even though both depend only on `(spec, art, timeS, repairedMask)`.
3. `axis-line` recomputed `cycle = smoothstep(AXIS_CYCLE_LO, AXIS_CYCLE_HI, -dcos(TWO_PI * dayPhase))` per sample and ran 3 full `artificialSegmentHealth` calls even when `deadMask === 0 && dimMask === 0`.

## Changes

- **`packages/light/src/artificial/state.ts`** (`266` LOC <= `600`):
  - Added zero-allocation 1-slot `seedHash32Cached` and unified unboxed `Float64Array` 1-slot caches in `resolveArtificialStateCached` (separate `_maskNums` and `_flickerNums` so 24-segment masks stay hot even when `timeS` advances every call, with exact `Object.is` number comparisons via `sameNum` and zero `HeapNumber` boxing on misses).
  - Replaced cross-file `clamp`/`smoothstep` imports inside hot mask/flicker evaluators with bit-identical module-local helpers.
- **`packages/light/src/wasm/params.ts`** (`302` LOC <= `600`):
  - Delegated `resolveArtificialParamsCached` directly to `resolveArtificialStateCached`, removing duplicate cache objects (`-58` lines).
- **`packages/light/src/wasm/runtime.ts`** (`338` LOC <= `600`):
  - Removed now-unused `evalArtificialStateWasm` (which compiled `light-kernel.wasm` only to call pure-TS cache lookup); kept `evalArtificialLightWasmInto` and all batch WASM paths intact (`packages/light/src/wasm/light-kernel.wasm` untouched: `4,089 B`, `0 B` delta).
- **`packages/light/src/artificial/artificial.ts`** (`542` LOC <= `600`):
  - Added unboxed 1-slot frame-invariant cache `_af = new Float64Array(13)` keyed on `(kind, timeS, spec, art, spec.seed, condition, dayLengthS, phase, radiusM, repairedMask)` caching `(deadMask, dimMask, globalFlicker, dimGain, dayPhase, cycle | railHealth, radiusM)` and reusing `afSeedHash` on moving-time misses for the same `(spec, seed)`.
  - Deduplicated triple `dcos(delta)` on `track-sun` into a single `cosD = _dcos(delta)` (`0-ULP` exact).
  - Added pristine-segment fast path (`deadMask === 0 && dimMask === 0` -> `1`), seam early-exit (`prev === cur` / `next === cur`), single `Math.floor`, and module-local cached hot imports.
  - Routed `artificialSegmentMasksInto`, `artificialFlickerInto`, and `artificialPackUniforms` through `resolveArtificialStateCached`.
  - Per Design 70, routed scalar `artificialLightInto` directly to `artificialLightIntoTs` because optimized pure-TS now strictly beats scalar `light-kernel.wasm` marshaling (`1.40–2.53×` faster on same-time, `1.04–1.09×` faster than prior default WASM on moving-time) and eliminates compiling the 2-page (`128 KiB/thread`) WASM module on all scalar lighting rings (`squares`, `orbital`, and `artificial`). SoA batch paths (`lightAtBatchInto`) retain lazy `light-kernel.wasm`.
- **`packages/light/src/light-scalar-cache.test.ts`** (`379` LOC <= `600`):
  - Updated lazy-instantiation test to verify `0` `light-kernel.wasm` compiles across all 3 scalar schemes (`squares`, `orbital`, `artificial`, plus masks/flicker/uniforms) while `lightAtBatchInto` lazily compiles it (`1` compile).
  - Added 0-ULP parity and invalidation tests covering same-time and moving-time sweeps across `axis-line` and `track-sun`, `-0`/`+0`/`NaN`/`|timeS| > 1e9`, in-place `RingSpec`/`art` mutations, and standalone `artificialSegmentMasksInto`/`artificialFlickerInto` caches against `evalArtificialLightWasmInto` and uncached `computeArtificial*`.
- **`packages/light/src/light.bench.ts`** (`496` LOC <= `600`):
  - Added `artificial 5k moving-t (TS)` / `(WASM)` rows alongside same-time `artificial 5k` and `artificial batch-1024`.

## Measurements

### Plain Node (`node v26.8.2`, no Vitest SSR wrapper, `50,000` calls, median of 11 rounds after 5 warmups)

Bit-exact accumulator sink across all variants: `1853391.84` (base 4-case) / `4101363.67` (6-case), `0-ULP` vs `evalArtificialLightWasmInto`.

| Workload (`50,000` calls) | Base TS | Base WASM (old default) | After default TS | Speedup vs Base TS | Speedup vs Old Default WASM |
| --- | ---: | ---: | ---: | ---: | ---: |
| `track-sun (cond=0.45)` same-t | `10.714 ms` (`214.3 ns`) | `5.908 ms` (`118.2 ns`) | **`3.518 ms` (`70.4 ns`)** | **`3.05×`** | **`1.68×`** |
| `axis-line (cond=0.45)` same-t | `10.163 ms` (`203.3 ns`) | `6.311 ms` (`126.2 ns`) | **`3.680 ms` (`73.6 ns`)** | **`2.76×`** | **`1.71×`** |
| `axis-line (cond=0.98)` same-t | `~10.1 ms` | `5.514 ms` (`110.3 ns`) | **`1.803 ms` (`36.1 ns`)** | **`~5.6×`** | **`3.06×`** |
| `track-sun (cond=0.45)` moving-t | `11.616 ms` (`232.3 ns`) | `6.429 ms` (`128.6 ns`) | **`5.904 ms` (`118.1 ns`)** | **`1.97×`** | **`1.09×`** |
| `axis-line (cond=0.45)` moving-t | `10.289 ms` (`205.8 ns`) | `7.141 ms` (`142.8 ns`) | **`6.851 ms` (`137.0 ns`)** | **`1.50×`** | **`1.04×`** |
| `axis-line (cond=0.98)` moving-t | `~10.2 ms` | `6.132 ms` (`122.6 ns`) | **`5.174 ms` (`103.5 ns`)** | **`~2.0×`** | **`1.19×`** |

### Vitest Logic Bench (`pnpm --filter @arcward/tool-bench run bench:logic -- --filter light`)

| Task | Base (`690e6f632`) | After | Speedup |
| --- | ---: | ---: | ---: |
| `artificial 5k (pure-ts)` | `11.74 ms` | **`2.31 ms`** | **`5.08×`** |
| `artificial 5k (default / wasm)` | `4.20 ms` | **`2.34 ms`** | **`1.79×`** |
| `artificial 5k moving-t` | — | **`2.75 ms`** | **`4.27×` vs old TS** |
| `artificial batch-1024 (pure-ts)` | `2.45 ms` | **`205.19 µs`** | **`11.94×`** |
| `artificial batch-1024 (wasm)` | `212.58 µs` | **`243.92 µs`** | steady (`track-sun` batch WASM `1.68×` in `wasm.test.ts`) |
| `artificialLightInto + artificialPackUniforms` (`artificial.test.ts`) | `0.500 µs/call` | **`0.274 µs/call`** | **`1.82×`** |
| `artificial scalar` (`faults.test.ts`, N=4096) | `1.160 ms` | **`0.504 ms`** | **`2.30×`** |

## Verification

- `pnpm --filter @arcward/light exec vitest run` — **12/12 files, 81/81 tests PASS** (1.20 s)
- `pnpm --filter @arcward/tool-bench run bench:logic -- --filter light` — **1/1 suite, 25 tasks, 9 pairs, 0 parity failures**
- `packages/light/package.json` defines no `test:browser` script (`test:node` only, `0` Chromium); full `pnpm check --strict` receipt posted on PR comment for the exact pushed head SHA.
