# 2026-12-09 — Hand-Written WAT/WASM Kernel for `desert-dunes-v1` (`perf-wasm-worldgen-desert-dunes-kernel`, Paul Request #13, Refs #736, #2219)

- **Agent / Model:** `worldgen-terrain` (`[antigravity gemini-flash-next]`)
- **Branch:** `antigravity/perf-wasm-worldgen-desert-dunes-kernel`
- **Scope (`owns`):**
  - `packages/worldgen/src/generators/desert-dunes-wasm/desert-dunes-kernel.wat` (NEW)
  - `packages/worldgen/src/generators/desert-dunes-wasm/desert-dunes-kernel.wasm` (NEW — **`2,310 B <= 4,096 B`**, `0` imports, static 2-page linear memory)
  - `packages/worldgen/src/generators/desert-dunes-wasm/build.ts` (NEW — `wat2wasm` build + `--check` verifier)
  - `packages/worldgen/src/generators/desert-dunes-wasm/bytes.ts` (NEW — generated base64 payload)
  - `packages/worldgen/src/generators/desert-dunes-wasm/runtime.ts` (NEW — pure-JS `B64_LUT` `atob`-free decode, lazy sync compilation/instantiation, octave `h0` caching, automatic pure-TS fallback)
  - `packages/worldgen/src/generators/desert-dunes-wasm/wasm.test.ts` (NEW — differential bit-exact parity, fallback, `--check`, and Rule-9 `@arcward/perfkit` `measureBudget` suite)
  - `packages/worldgen/src/generators/desert-dunes-v1.ts` (minimal wiring inside `dunesGenerateTile`, preserving pure-TS fallback)
  - `docs/log/2026-12-09-perf-wasm-worldgen-desert-dunes-kernel.md`
  - Zero edits to `registry.ts`, `public.ts`, `index.ts`, `packages/core`, `pnpm-lock.yaml`, or workflows.

## What was built

1. **Zero-import `<= 4,096 B` WAT/WASM `f64` kernel (`desert-dunes-kernel.wat` -> `2,310 B` `.wasm`):**
   - **Static 2-page linear memory (`131,072 B`, `0` `memory.grow`):**
     - `0..4095`: `GX[256]`, `GY[256]` (`dcos`/`dsin` × `sqrt(2)` gradients).
     - `4096..12991`: cached octave `h0` seeds (`builder`, `fbm`), `OUT_MINMAX`, 1D column/row precomputed trig/warp/escarpment lift tables, separable octave scratch.
     - `13056..17280`: `OUT_MAT[4225]` (`u8`).
     - `18432..54343`: `BUF_A[4489]` (`macroFbm`); `55296..91207`: `BUF_B[4489]` (`detailFbm`); `92160..110115`: `OUT_HEIGHTS[4489]` (`f32`).
   - **Separable per-octave noise (`$accumFbm2`):** shared across macro `builderSeed` and local `fbmSeed` fields (67× column prep + register-cached cell gradients across same-cell spans).
   - **Single-pass desert landform & material pipeline:** bit-exact `$floorMod1` (`a - f64.trunc(a)` with exact negative wrap) driving asymmetric barchan & star dune profiles (`$asymDuneWave`), flat-topped sandstone yardang mesas, sunken emerald oasis pools/vegetation fringes, `f32` demotion, `f64` `minH`/`maxH`, and `u8` material classification.
2. **Synchronous runtime & fallback (`runtime.ts`):**
   - Pure-JS `B64_LUT` `atob`-free base64 decode safe across Node, browsers, and Cloudflare Workers.
   - Strict finite/range guards and transparent pure-TS fallback when `WebAssembly === undefined` or inputs fall outside kernel invariants.
   - Standalone copied `heights`/`material` buffers so consecutive `generateTile` calls never alias linear memory.
   - *(Note: `desert-dunes-v1.ts:222-223` computes `wrappedTs = floorMod(ts, Math.max(1, Math.floor(ctx.tilesAround0 / step)))` in TS and passes `wrappedTs` into the kernel so WASM matches TS bit-for-bit without changing existing TS wrapping semantics.)*

## Verification & Measurements

- **Binary & module invariants:**
  - `desert-dunes-kernel.wasm`: **`2,310 B <= 4,096 B`** (`1,786 B` headroom), **`0` WASM imports**, static **`2` pages (`131,072 B`)**, `WebAssembly.validate === true`, `build.ts --check` PASS.
- **Differential parity (`wasm.test.ts`):**
  - **0 ULP bit-exact (`Object.is(minH, minH)` & `Object.is(maxH, maxH)`, `0` Float32 bit diffs, `100%` `material` match)** vs pure TS across `presets.small`, `presets.bishop`, **`presets.great` (including `s = 0 / C` seams)**, `cylinderPresets.islandThree` (L0..L7), `cylinderPresets.rama`, yardang mesas, oasis pools/fringes, rim/cap escarpments, `NaN`, and `-0`.
- **Performance (`@arcward/perfkit` `measureBudget`, `0` raw `performance.now()`, `0` wall-clock ratio assertions):**
  - `[desert-dunes-wasm] L0 tile`: **`wasm = 0.217 ms`** (`normalisedMs = 0.066 ms`, `runnerFactor = 3.30`, real budget `2 ms`, Rule-9 `10x` CI cap `20 ms`) vs pure TS **`7.787 ms`** (**`~35.8x` informational speedup**).
- **Checks run:**
  - `node packages/worldgen/src/generators/desert-dunes-wasm/build.ts --check`
  - `pnpm exec biome check packages/worldgen/src/generators/desert-dunes-wasm/ packages/worldgen/src/generators/desert-dunes-v1.ts`
  - `pnpm --filter @arcward/worldgen exec tsc --noEmit`
  - `pnpm --filter @arcward/worldgen exec vitest run --project node src/generators/`
  - `node tools/check/src/cli.ts`
  - `pnpm --filter @arcward/web build`
