# 2026-12-09 — Hand-Written WAT/WASM Kernel for `alpine-fjord-v1` (`perf-wasm-worldgen-alpine-fjord-kernel`, Paul Request #13, Refs #736, #2219)

- **Agent / Model:** `worldgen-terrain` (`[antigravity gemini-pro-next]`)
- **Branch:** `antigravity/perf-wasm-worldgen-alpine-fjord-kernel`
- **Scope (`owns`):**
  - `packages/worldgen/src/generators/alpine-fjord-wasm/alpine-fjord-kernel.wat` (NEW)
  - `packages/worldgen/src/generators/alpine-fjord-wasm/alpine-fjord-kernel.wasm` (NEW — **`2,538 B <= 4,096 B`**, `0` imports, static 2-page linear memory)
  - `packages/worldgen/src/generators/alpine-fjord-wasm/build.ts` (NEW — `wat2wasm` build + `--check` verifier)
  - `packages/worldgen/src/generators/alpine-fjord-wasm/bytes.ts` (NEW — generated base64 payload)
  - `packages/worldgen/src/generators/alpine-fjord-wasm/runtime.ts` (NEW — pure-JS `B64_LUT` `atob`-free decode, lazy sync compilation/instantiation, octave `h0` caching, automatic pure-TS fallback)
  - `packages/worldgen/src/generators/alpine-fjord-wasm/wasm.test.ts` (NEW — differential bit-exact parity, fallback, `--check`, and Rule-9 `@arcward/perfkit` `measureBudget` suite)
  - `packages/worldgen/src/generators/alpine-fjord-v1.ts` (minimal wiring inside `fjordGenerateTile`, preserving pure-TS fallback)
  - `docs/log/2026-12-09-perf-wasm-worldgen-alpine-fjord-kernel.md`
  - Zero edits to `registry.ts`, `public.ts`, `index.ts`, `packages/core`, `pnpm-lock.yaml`, or workflows.

## What was built

1. **Zero-import `<= 4,096 B` WAT/WASM `f64` kernel (`alpine-fjord-kernel.wat` -> `2,538 B` `.wasm`):**
   - **Static 2-page linear memory (`131,072 B`, `0` `memory.grow`):**
     - `0..4095`: `GX[256]`, `GY[256]` (`dcos`/`dsin` × `sqrt(2)` gradients).
     - `4096..13655`: cached octave `h0` seeds (`builder`, `fbm`, `ridged`), `OUT_MINMAX`, 1D column/row precomputed trig/warp/reach/edgeLift tables, and separable octave scratch.
     - `13696..17920`: `OUT_MAT[4225]` (`u8`).
     - `18432..128071`: `BUF_A` (`macroFbm`), `BUF_B` (`fbmLocal`), `BUF_C` (`ridgeVal`), with `f32` `OUT_HEIGHTS` overlaid in-place on `BUF_C` at `92160 + 4*idx < 92160 + 8*idx` (strictly behind `f64` reads, zero hazard).
   - **Separable per-octave noise (`$accumField`):** shared across macro `builderSeed` and local `fbm2`/`ridged2` fields (67× column prep + register-cached cell gradients across same-cell spans).
   - **Exact `$floorMod1`:** `a - f64.trunc(a)` with exact negative wrap matching `@arcward/core` `floorMod(a, 1)` bit-for-bit across sinuous fjord inlets and hanging cirque tarns.
2. **Synchronous runtime & fallback (`runtime.ts`):**
   - Pure-JS `B64_LUT` `atob`-free base64 decode safe across Node, browsers, and Cloudflare Workers.
   - Strict finite/range guards and transparent pure-TS fallback when `WebAssembly === undefined` or inputs fall outside kernel invariants.
   - Standalone copied `heights`/`material` buffers so consecutive `generateTile` calls never alias linear memory.

## Verification & Measurements

- **Binary & module invariants:**
  - `alpine-fjord-kernel.wasm`: **`2,538 B <= 4,096 B`** (`1,558 B` headroom), **`0` WASM imports**, static **`2` pages (`131,072 B`)**, `WebAssembly.validate === true`, `build.ts --check` PASS.
- **Differential parity (`wasm.test.ts`):**
  - **0 ULP bit-exact (`Object.is(minH, minH)` & `Object.is(maxH, maxH)`, `0` Float32 bit diffs, `100%` `material` match)** vs pure TS across `presets.small`, `presets.bishop`, **`presets.great` (including `s = 0 / C` seams)**, `cylinderPresets.islandThree` (**including non-power-of-two `L7 ts = 2`**), `cylinderPresets.rama`, levels `0..12`, deep fjords, cirque snow peaks, hanging tarns, rim/cap foothills, `NaN`, and `-0`.
- **Performance (`@arcward/perfkit` `measureBudget`, `0` raw `performance.now()`, `0` wall-clock ratio assertions):**
  - `[alpine-fjord-wasm] L0 tile`: **`wasm = 0.315 ms`** (`normalisedMs = 0.315 ms`, `runnerFactor = 1.00`, real budget `2 ms`, Rule-9 `10x` CI cap `20 ms`) vs pure TS **`13.044 ms`** (**`~41.5x` informational speedup**).
- **Checks run:**
  - `node packages/worldgen/src/generators/alpine-fjord-wasm/build.ts --check`
  - `pnpm exec biome check packages/worldgen/src/generators/alpine-fjord-wasm/ packages/worldgen/src/generators/alpine-fjord-v1.ts`
  - `pnpm --filter @arcward/worldgen exec tsc --noEmit`
  - `pnpm --filter @arcward/worldgen exec vitest run --project node src/generators/`
  - `node tools/check/src/cli.ts`
  - `pnpm --filter @arcward/web build`
