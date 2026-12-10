# 2026-12-09 — Hand-Written WAT/WASM Kernel for `archipelago-v1` (`perf-wasm-worldgen-archipelago-kernel`, Paul Request #13, Refs #736, #2219)

- **Agent / Model:** `worldgen-terrain` (`[antigravity gemini-pro-next]`)
- **Branch:** `antigravity/perf-wasm-worldgen-archipelago-kernel`
- **Scope (`owns`):**
  - `packages/worldgen/src/generators/archipelago-wasm/archipelago-kernel.wat` (NEW)
  - `packages/worldgen/src/generators/archipelago-wasm/archipelago-kernel.wasm` (NEW — **`3,955 B <= 4,096 B`**, `0` imports, static 2-page linear memory)
  - `packages/worldgen/src/generators/archipelago-wasm/build.ts` (NEW — `wat2wasm` build + `--check` verifier)
  - `packages/worldgen/src/generators/archipelago-wasm/bytes.ts` (NEW — generated base64 payload)
  - `packages/worldgen/src/generators/archipelago-wasm/runtime.ts` (NEW — pure-JS `B64_LUT` `atob`-free decode, lazy sync compilation/instantiation, octave `h0` caching, automatic pure-TS fallback)
  - `packages/worldgen/src/generators/archipelago-wasm/wasm.test.ts` (NEW — differential parity, fallback, `--check`, and Rule-9 `@arcward/perfkit` `measureBudget` suite)
  - `packages/worldgen/src/generators/archipelago-v1.ts` (minimal wiring inside `archipelagoGenerateTile`, preserving pure-TS fallback)
  - `docs/log/2026-12-09-perf-wasm-worldgen-archipelago-kernel.md`
  - Zero edits to `registry.ts`, `public.ts`, `index.ts`, `packages/core`, `pnpm-lock.yaml`, or workflows.

## What was built

1. **Zero-import `<= 4,096 B` WAT/WASM `f64` kernel (`archipelago-kernel.wat` -> `3,955 B` `.wasm`):**
   - **Static 2-page linear memory (`131,072 B`, `0` `memory.grow`):**
     - `0..4095`: `GX[256]`, `GY[256]` (`dcos`/`dsin` × `sqrt(2)` gradients).
     - `4096..10439`: cached octave `h0` seeds (`chain`, `fbm`, `ridged`), `OUT_MINMAX`, column/row coordinate & `boundaryRiseM` tables, separable octave scratch.
     - `10496..11071`: `CELL_CACHE[9 * 64 B]` periodic 3×3 Voronoi cell cache.
     - `12288..48199` (`BUF_A`) + `49152..85063` (`BUF_B`): reused across Phase 1 (`fbm2` + `ridged2` combined in-place into `BUF_A`) and Phase 2 (`3`-octave `chainBias` written into freed `BUF_B`).
     - `86016..108672`: `OUT_HEIGHTS[4489]` (`f32`) + `OUT_MAT[4225]` (`u8`).
   - **Separable per-octave noise (`$accumField`):** column wrap/floor/`hashLane`/quintic fade runs 67× per octave instead of 4,489×, with register-cached cell gradients across same-cell spans.
   - **Periodic 3×3 Voronoi cell cache (`$fillAtollCache`) in `i64`:** safe past Great Ringworld `periodCells > 2^31`; hashes, jittered centers, and `dcos/dsin(gapAngle)` run ~1–4× per L0 tile instead of ~200,000×, with exact `spawnU < 0.3199` pruning and AABB rejection before exact Veltkamp `$dhypot`.
   - **Exact deterministic pure-WAT math:** bit-exact xxHash32 (`$hashLane`, `$hashY`, `$hash2Unit`), Veltkamp-splitting `$dhypot` (0 ULP), and 115-bit 2-round Cody-Waite fdlibm `$trigSmall` (0 ULP on `[0, 22]`) for atoll breach gaps and volcanic flank terraces.
2. **Synchronous runtime & fallback (`runtime.ts`):**
   - Pure-JS `B64_LUT` `atob`-free base64 decode safe across Node, browsers, and Cloudflare Workers.
   - Strict finite/range guards and transparent pure-TS fallback when `WebAssembly === undefined` or inputs fall outside kernel invariants.
   - Standalone output copies (`new Float32Array`, `new Uint8Array`) so consecutive `generateTile` calls never alias linear memory.

## Verification & Measurements

- **Binary & module invariants:**
  - `archipelago-kernel.wasm`: **`3,955 B <= 4,096 B`** (`141 B` headroom), **`0` WASM imports**, static **`2` pages (`131,072 B`)**, `WebAssembly.validate === true`, `build.ts --check` PASS.
- **Differential parity (`wasm.test.ts`):**
  - **`0` Float32 bit diffs**, **`<= 1e-12` `f64` `minH`/`maxH`**, and **`100%` `material` match** vs pure TS across `presets.small`, `presets.bishop`, **`presets.great` (including `s = 0 / C` seams)**, `cylinderPresets.islandThree` (**including non-power-of-two `L7 ts = 2`**), `cylinderPresets.rama`, levels `0..12` (including multi-cell L5 tiles hitting both crescent atolls and volcanic spires), rim/cap boundary rises, deep ocean bathymetry, `NaN`, and `-0`.
- **Performance (`@arcward/perfkit` `measureBudget`, `0` raw `performance.now()`, `0` wall-clock ratio assertions):**
  - `[archipelago-wasm] L0 tile`: **`wasm = 0.340 ms`** (`normalisedMs = 0.340 ms`, `runnerFactor = 1.00`, real budget `2 ms`, Rule-9 `10x` CI cap `20 ms`) vs pure TS **`17.509 ms`** (**`~51.6x` informational speedup**).
- **Checks run:**
  - `node packages/worldgen/src/generators/archipelago-wasm/build.ts --check`
  - `pnpm exec biome check packages/worldgen/src/generators/archipelago-wasm/ packages/worldgen/src/generators/archipelago-v1.ts`
  - `pnpm --filter @arcward/worldgen exec tsc --noEmit`
  - `pnpm --filter @arcward/worldgen exec vitest run --project node src/generators/`
  - `node tools/check/src/cli.ts`
  - `pnpm --filter @arcward/web build`
