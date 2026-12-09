# 2026-12-09 — `render/starwell-beams` WAT/WASM Kernel (`Refs #736`)

- **Tool / Model:** Antigravity (`@render-trees`, `auto`)
- **Branch:** `antigravity/perf-wasm-render-starwell-beams-kernel`
- **Refs:** `#736`

## What I Did

1. **Hand-wrote `packages/render/src/starwell-beams/wasm/beams-kernel.wat`** and compiled it via `packages/render/src/starwell-beams/wasm/build.ts` (`wat2wasm` + `WebAssembly.validate` + `--check` reproducibility verification) into `beams-kernel.wasm` and `bytes.ts`:
   - **Size:** `1,842 bytes` (strictly `<= 4,096 B` synchronous `new WebAssembly.Module` cap; `2,254 B` headroom).
   - **Imports:** `0` (`WebAssembly.Module.imports(mod)` is `[]`).
   - **Memory:** Fixed 1-page static linear memory (`(memory (export "mem") 1 1)`, `65,536 B`, `0` `memory.grow`).
   - **Exports:**
     - `deltaPosS(aTs0, aS, bTs0, bS, circM)` — bit-exact mirror of `@arcward/core`'s `deltaPosS` backed by an IEEE-754 bit-exact `$frem` restoring-division remainder handling subnormals, large tile indices, wrap seams, `-0`, `NaN`, and `±Infinity`.
     - `packBeams(inputCount, maxOut, indexOffset, writeUniforms)` — packs up to `512` beams per call from static arena `beamsIn[256..41215]` into `storageOut[41216..57599]` (`8 x f32` per beam) and `uniformOut[128..175]` (`12 x f32`), preserving exact `cleanFinite`/`clamp` `-0 -> +0` normalization, original-index `i * 0.17` `phaseOffset` fallback across skipped candidates, exact `len2 = x*x+y*y+z*z > 1e-8` camera-basis fallback, and exact early-exit (`-1`) sentinel behavior on vacuum / invalid circumference / empty input.
2. **Implemented `packages/render/src/starwell-beams/wasm/runtime.ts`:**
   - Zero runtime import cycle (`import type` only from `../beams.ts`).
   - Pure-JS `B64_LUT` (`atob`-free) base64 decoder (`getStarwellBeamsWasmBytes`).
   - Lazy synchronous compilation (`getStarwellBeamsWasmModule`, `seedStarwellBeamsWasmModule`) with automatic pure-TS fallback when `WebAssembly === undefined` or instantiation fails.
   - Zero-allocation `packStarwellBeamsWasm` (reuses fixed TypedArray views with scalar copy loops, `0` heap allocations per `encode()` call) and chunked `packStarwellBeamsFlatWasm` (`STARWELL_BEAM_FLAT_STRIDE = 10`, supporting `> 512` candidate pools across `512`-item static arena chunks).
3. **Minimal wiring in `packages/render/src/starwell-beams/beams.ts`:**
   - Retained exact pure-TS reference `packStarwellBeamsIntoTs`.
   - Wired `packStarwellBeamsInto` to call `packStarwellBeamsWasm` first and automatically fall back to `packStarwellBeamsIntoTs` when WASM is unavailable.
4. **Added `packages/render/src/starwell-beams/wasm/wasm.test.ts`:**
   - Verifies `<= 4,096 B`, `0` imports, `65,536 B` fixed memory, `atob === undefined` pure-JS `B64_LUT` decode, `seedStarwellBeamsWasmModule`, and `WebAssembly === undefined` cold-boot pure-TS fallback.
   - Verifies bit-exact (`Object.is`) `deltaPosSWasm` and `packStarwellBeamsInto` parity across all `@arcward/ringspec` open ring `presets` and `cylinderPresets`, `s = 0` wrap seams, antipodal `-C/2 -> +C/2`, multi-revolution `ts0`, subnormals, null candidate holes, `reducedMotion`, `camRight`/`camUp` overflow & tiny-vector fallbacks, vacuum/empty/all-filtered sentinel preservation, and `1,120`-candidate 3-chunk flat batches with adversarial `NaN`/`1e308` flags.
   - `@arcward/perfkit` `measureBudget` benchmarks (`0` raw `performance.now()`) enforcing Rule-9 `10x` `normalisedMs` caps and printing measured WASM vs pure-TS timings.

## Measurements (`@arcward/perfkit` `measureBudget`, `rounds: 6, warmups: 2, pauseMs: 10`)

- **Binary size:** `beams-kernel.wasm` = `1,842 bytes` (`<= 4,096 B`), `0` imports, `65,536 B` fixed static memory.
- **Hot per-frame `packStarwellBeamsInto` (`12` beams x `64` frames):**
  - WASM: `0.0973 ms` normalised (`factor=1.00`) vs Pure-TS: `0.1168 ms` (**`1.20x`** speedup; real budget `<= 0.25 ms`, CI 10x cap `2.5 ms`).
- **Chunked flat `packStarwellBeamsFlatWasm` (`512` beams x `8` batches):**
  - WASM: `0.0688 ms` normalised (`factor=1.00`) vs Pure-TS (pre-sliced): `0.1776 ms` (**`2.58x`** speedup; real budget `<= 0.30 ms`, CI 10x cap `3.0 ms`).

## Verification

- `node packages/render/src/starwell-beams/wasm/build.ts --check` — passed (`1842 bytes <= 4096`).
- `pnpm exec biome check packages/render/src/starwell-beams/wasm/ packages/render/src/starwell-beams/beams.ts` — passed (`0` issues).
- `pnpm --filter @arcward/render exec tsc --noEmit -p tsconfig.json` — passed.
- `CI=1 pnpm --filter @arcward/render exec vitest run --project node src/starwell-beams/` — passed (`2/2` files, `7/7` tests).
- `node tools/check/src/cli.ts` — passed (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden, ui-hygiene, content-manifest`).
- `pnpm --filter @arcward/web build` — passed (`1,522` modules).

## What I Learned

- Implementing IEEE-754 `fmod` (`$frem`) via 53-bit `i64` restoring division in WAT (~130 bytes) achieves 100% bit-exact (`Object.is`) `deltaPosS` parity across every open ring and O'Neill cylinder preset without large-coordinate fallback paths, while returning in 3 instructions on the common `|dt| < tiles` path.
- Avoiding `.subarray()` in the hot 12-beam `packStarwellBeamsWasm` copy loops keeps `StarwellBeamsPass.encode()` strictly zero-allocation per frame while still delivering a `1.20x` speedup on 12-beam object arrays and `2.58x` on 512-beam flat batches.

## Left Unfinished

- None (ready for coordinator audit and PR landing).
