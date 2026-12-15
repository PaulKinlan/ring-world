# 2026-12-15 — Bypass slower scalar WASM on squares/orbital & add 1-slot `lightAtInto` cache (`#6586`)

- **Issue:** `#6586` (`Refs #5374`, `Refs #5376`, `found,perf,size-S`)
- **PR:** `#6587`
- **Role:** `[antigravity m4-bundle]`
- **Branch:** `antigravity/perf-light-scalar-cache` (base `origin/main@49ccce8e4`)

## Why (Design 70)

Plain-Node benchmarks (without Vitest SSR export-getter overhead; prior log `docs/log/2026-12-13-gh-5641.md` and re-measured below) showed scalar `light-kernel.wasm` marshaling is slower than V8 TurboFan pure TS on `squares`, `orbital`, and faulted scalar `squares`:

- `squares` scalar (50k): `4.792 ms` TS vs `5.474 ms` WASM (`0.88×` WASM).
- `orbital` scalar (50k): `3.568 ms` TS vs `4.371 ms` WASM (`0.82×` WASM).
- `squares+8faults` scalar (50k): `4.050 ms` TS vs `4.861 ms` WASM (`0.83×` WASM).
- Meanwhile, `artificial` scalar (`1.80×` WASM) and SoA batch paths (`lightAtBatchInto` / `lightAtBatchWithFaultsInto`) remain strong WASM wins.

Across `packages/` and `apps/`, `149` non-test caller files (`111` in `packages/render/src/`) invoke scalar `frameLightAtInto` / `lightAtInto` / `lightAt` (frequently with identical `(spec, absS, u, timeS, repairedMask)` per frame), while `0` non-test callers invoke `lightAtBatchInto` or `lightAtBatchWithFaultsInto`. Bypassing scalar WASM on `squares` and `orbital` speeds up scalar calls and eliminates `light-kernel.wasm` decode/compile/instantiate and its 2-page (`128 KiB/thread`) linear memory residency on default `squares` and `orbital` rings.

## Changes

- **`packages/light/src/squares.ts`** (`247` LOC): removed `evalSquaresLightWasmInto` call from `squaresLightInto`; delegates directly to `squaresLightIntoTs`. Because `lightAtWithFaultsInto` in `packages/light/src/faults/eval.ts` delegates to `squaresLightInto`, faulted scalar `squares` is also covered.
- **`packages/light/src/orbital.ts`** (`167` LOC): removed `evalOrbitalLightWasmInto` call from `orbitalLightInto`; delegates directly to `orbitalLightIntoTs` (also covers faulted scalar `orbital`).
- **`packages/light/src/wasm/runtime.ts`** (`357` LOC): added `isLightTsFallbackForced()` (for cache keying so `setForceLightTsFallback` parity tests cannot hit a stale entry) and `isLightWasmInstantiatedForTest()` (for lazy-instantiation verification). `evalSquaresLightWasmInto`, `evalOrbitalLightWasmInto`, `artificial` scalar WASM, and all batch WASM paths remain intact and lazy. `packages/light/src/wasm/light-kernel.wasm` is untouched (`4,089 B`, `0 B` binary delta).
- **`packages/light/src/light.ts`** (`343` LOC): added a zero-allocation 1-slot last-call cache for unfaulted `lightAtInto` (`faults === undefined`):
  - Stores all 17 numeric key/output fields in a single unboxed `Float64Array(17)` so misses allocate `0` V8 `HeapNumber`s (an initial version using module-level `let` numbers boxed on every miss and regressed varying-`s` by `+28–57%`; moving to `Float64Array(17)` + splitting `tryCachedLightInto` / `storeCommon` eliminated that regression on `squares` and `orbital`).
  - Validates `out` first (invalid `out` still throws `RangeError`).
  - Compares `absS` first so varying-position misses short-circuit immediately, using `sameNum` (exact `Object.is` semantics for `-0` and `NaN` via `Number.isNaN`) and `cHasAlpha` for `star?.angularRadiusRad === undefined`, plus reference and field checks for `spec`, `light`, scheme sub-object (`plates` / `orbit` / `artificial`), `star`, `circumferenceM`, `radiusM`, `repairedMask`, `isLightTsFallbackForced()`, `spec.seed`, `art.kind`, and all scheme scalar parameters so in-place mutations never return stale values.
  - Copies the 5 output primitives into `out` on hit so caller mutations cannot poison the cache.
- **`packages/light/src/light-scalar-cache.test.ts`** (`261` LOC): unit tests verifying:
  1. Fresh module graph with a `WebAssembly.Module` spy filtered to `LIGHT_KERNEL_WASM_B64` bytes confirms `lightAtInto`, `lightAt`, `frameLightAtInto`, and faulted `lightAtInto` on `squares` and `orbital` perform `0` `light-kernel.wasm` compiles (`isLightWasmInstantiatedForTest() === false`), while `artificial` and `lightAtBatchInto` lazily instantiate it (`1` compile).
  2. `Object.is` bit-exact parity across all 3 schemes, caller mutation isolation on `out`, and `RangeError` on invalid `out`.
  3. Cache invalidation on `-0`/`+0`, `NaN`, `repairedMask`, `setForceLightTsFallback`, `faults`, and every mutable `RingSpec` / sub-block field.
- **`packages/light/src/light.bench.ts`** (`465` LOC): added `squares 5k (cached)` and `artificial 5k (cached)` rows and documented that scalar `squares`/`orbital` `(TS)` and `(WASM)` rows both run pure TS per Design 70.

## Measurements

### Plain Node (`node v26.8.2`, no Vitest SSR wrapper)

3 interleaved runs each on `49ccce8e4` (base) vs `76ec229e6` (after), `50,000` calls per round (`5` warmup + `15` timed rounds, median of medians).

- **0-ULP parity hash** (`64` samples × `4` configs × `5` `float64` fields, exact IEEE-754 bit mix): `3862188245` vs `3862188245` (`3/3` exact match).
- **Accumulator sink:** `10596942` vs `10596942` (`3/3` exact match).

| Benchmark (`50,000` calls) | Base (`ms`) | After (`ms`) | Base (`ns/call`) | After (`ns/call`) | Speedup |
| --- | ---: | ---: | ---: | ---: | ---: |
| `squares` varying-`s` (default) | `5.474` | `4.746` | `109.5` | `94.9` | **`1.15×`** |
| `squares` varying-`s` (`forceTs`) | `4.792` | `4.708` | `95.8` | `94.2` | `1.02×` |
| `orbital` varying-`s` (default) | `4.371` | `4.005` | `87.4` | `80.1` | **`1.09×`** |
| `orbital` varying-`s` (`forceTs`) | `3.568` | `4.034` | `71.4` | `80.7` | `0.88×` |
| `squares+8faults` varying-`s` (default) | `4.861` | `4.050` | `97.2` | `81.0` | **`1.20×`** |
| `artificial` varying-`s` (default, WASM kept) | `6.262` | `7.594` | `125.2` | `151.9` | `0.82×` |
| `artificial` varying-`s` (`forceTs`) | `11.302` | `12.226` | `226.0` | `244.5` | `0.92×` |
| `frameLightAtInto` `squares` same-pos | `5.188` | `1.085` | `103.8` | `21.7` | **`4.78×`** |
| `frameLightAtInto` `orbital` same-pos | `4.096` | `1.068` | `81.9` | `21.4` | **`3.84×`** |
| `frameLightAtInto` `artificial` same-pos | `5.523` | `1.180` | `110.5` | `23.6` | **`4.68×`** |

Trade-off note: `artificial` varying-`s` (50k distinct coordinates, `0%` hit rate) adds `+1.33 ms` (`+26.6 ns/call`) from populating the 1-slot cache snapshot on every miss; same-position per-frame calls on `artificial` drop from `110.5` to `23.6 ns/call` (`4.68×`), and bulk distinct-coordinate queries should use `lightAtBatchInto`.

### Logic bench (`pnpm --filter @arcward/tool-bench run bench:logic -- --filter light`)

Ran on `76ec229e6` (`1/1` suite, `23` tasks, `8` pairs):

- `squares 5k (cached)`: `943.88 us` p50 (vs `11.01 ms` uncached under Vitest SSR).
- `artificial 5k (cached)`: `943.92 us` p50 (vs `4.55 ms` WASM under Vitest SSR).
- `squares 5k` (`1.00×`), `squares+8faults 5k` (`0.99×`), `orbital 5k` (`1.01×`): all `TIE_OVERLAP` (both variants execute pure TS).
- `artificial 5k` (`2.60×`), `squares batch-1024` (`8.16×`), `artificial batch-1024` (`8.25×`), `faults batch-1024` (`20.36×`), `orbital batch-1024` (`21.98×`): all remain `WASM_WINS`.

## Verification

- `packages/light/package.json` defines no `test:browser` script (`test:node` only), so `pnpm check --strict` executes `0` Chromium/browser tests.
- Full check receipt recorded on PR `#6587` comment for the final pushed head SHA.
