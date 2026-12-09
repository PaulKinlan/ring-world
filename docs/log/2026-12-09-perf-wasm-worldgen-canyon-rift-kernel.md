# 2026-12-09 — Hand-Written WAT/WASM Kernel for `canyon-rift-v1` (`perf-wasm-worldgen-canyon-rift-kernel`, Paul Request #13, Refs #736, #2219)

- **Agent / Model:** `worldgen-terrain` (`[antigravity gemini-pro-next]`)
- **Branch:** `antigravity/perf-wasm-worldgen-canyon-rift-kernel`
- **Scope (`owns`):**
  - `packages/worldgen/src/generators/canyon-rift-wasm/canyon-rift-kernel.wat` (NEW)
  - `packages/worldgen/src/generators/canyon-rift-wasm/canyon-rift-kernel.wasm` (NEW — **`2,335 B <= 4,096 B`**, `0` imports, static 2-page linear memory)
  - `packages/worldgen/src/generators/canyon-rift-wasm/build.ts` (NEW — `wat2wasm` build + `--check` verifier)
  - `packages/worldgen/src/generators/canyon-rift-wasm/bytes.ts` (NEW — generated base64 payload)
  - `packages/worldgen/src/generators/canyon-rift-wasm/runtime.ts` (NEW — pure-JS `B64_LUT` `atob`-free decode, lazy sync compilation/instantiation, octave `h0` caching, automatic pure-TS fallback)
  - `packages/worldgen/src/generators/canyon-rift-wasm/wasm.test.ts` (NEW — differential bit-exact parity, fallback, `--check`, and Rule-9 `@arcward/perfkit` `measureBudget` suite)
  - `packages/worldgen/src/generators/canyon-rift-v1.ts` (minimal wiring inside `canyonGenerateTile`, preserving pure-TS fallback)
  - `docs/log/2026-12-09-perf-wasm-worldgen-canyon-rift-kernel.md`
  - Zero edits to `registry.ts`, `public.ts`, `index.ts`, `packages/core`, `pnpm-lock.yaml`, or workflows.

## What was built

1. **Zero-import `<= 4,096 B` WAT/WASM `f64` kernel (`canyon-rift-kernel.wat` -> `2,335 B` `.wasm`):**
   - **Static 2-page linear memory (`131,072 B`, `0` `memory.grow`):**
     - `0..4095`: `GX[256]`, `GY[256]` (`dcos`/`dsin` × `sqrt(2)` gradients).
     - `4096..9087`: cached octave `h0` seeds (`macro`, `rift`, `trib`, `fbm`, `ridged`), `OUT_MINMAX`, column/row coordinate & `escarpmentRiseM` tables, separable octave scratch.
     - `9216..13440`: `OUT_MAT[4225]` (`u8`).
     - `14336..50247` (`BUF_A`), `51200..87111` (`BUF_B`), `88064..123975` (`BUF_C`): zero-hazard buffer reuse across all 5 periodic noise fields:
       - Phase 1: `macroOct` (`gain=0.48`) -> `BUF_A`, `riftOct` -> `BUF_B`, `tribOct` (`2x` coords/period) -> `BUF_C`; combined with monotone geological terracing (`applyGeologicalTerraces`) into `BUF_A`, freeing `BUF_B` and `BUF_C`.
       - Phase 2: local `fbm2` -> `BUF_B`, local `ridged2` -> `BUF_C`.
       - Phase 3: final combine writes `f32` `OUT_HEIGHTS[idx]` at `88064 + 4*idx` strictly behind `f64` reads at `88064 + 8*idx`, tracking `f64` `minH`/`maxH` and classifying `u8` material into `OUT_MAT`.
   - **Separable per-octave noise (`$accumField`):** column wrap/floor/`hashLane`/quintic fade runs 67× per octave instead of 4,489×, with register-cached cell gradients across same-cell spans.
2. **Synchronous runtime & fallback (`runtime.ts`):**
   - Pure-JS `B64_LUT` `atob`-free base64 decode safe across Node, browsers, and Cloudflare Workers.
   - Strict finite/range guards and transparent pure-TS fallback when `WebAssembly === undefined` or inputs fall outside kernel invariants.
   - Standalone output copies (`new Float32Array`, `new Uint8Array`) so consecutive `generateTile` calls never alias linear memory.

## Verification & Measurements

- **Binary & module invariants:**
  - `canyon-rift-kernel.wasm`: **`2,335 B <= 4,096 B`** (`1,761 B` headroom), **`0` WASM imports**, static **`2` pages (`131,072 B`)**, `WebAssembly.validate === true`, `build.ts --check` PASS.
- **Differential parity (`wasm.test.ts`):**
  - **0 ULP bit-exact (`Object.is(minH, minH)` & `Object.is(maxH, maxH)`, `0` Float32 bit diffs, `100%` `material` match)** vs pure TS across `presets.small`, `presets.bishop`, **`presets.great` (including `s = 0 / C` seams)**, `cylinderPresets.islandThree` (**including non-power-of-two `L7 ts = 2`**), `cylinderPresets.rama`, levels `0..12` (including multi-cell L5 tiles hitting mesas, stratified walls, tributary slot gorges, and chasm rivers), rim/cap escarpments, `NaN`, and `-0`.
- **Performance (`@arcward/perfkit` `measureBudget`, `0` raw `performance.now()`, `0` wall-clock ratio assertions):**
  - `[canyon-rift-wasm] L0 tile`: **`normalisedMs = 0.406 ms`** (`wasm = 0.751 ms`, `runnerFactor = 1.85`, real budget `2 ms`, Rule-9 `10x` CI cap `20 ms`) vs pure TS **`70.739 ms`** (**`~94.2x` informational speedup** under parallel suite load).
- **Checks run:**
  - `node packages/worldgen/src/generators/canyon-rift-wasm/build.ts --check`
  - `pnpm exec biome check packages/worldgen/src/generators/canyon-rift-wasm/ packages/worldgen/src/generators/canyon-rift-v1.ts`
  - `pnpm --filter @arcward/worldgen exec tsc --noEmit`
  - `pnpm --filter @arcward/worldgen exec vitest run --project node src/generators/`
  - `node tools/check/src/cli.ts`
  - `pnpm --filter @arcward/web build`
