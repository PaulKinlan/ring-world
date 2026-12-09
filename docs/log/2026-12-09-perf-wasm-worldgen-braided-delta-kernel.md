# 2026-12-09 — Perf(worldgen/braided-delta): 4,031 B Zero-Import WAT/WASM Kernel (`braided-delta-v1`)

- **Tool / Model:** Antigravity (`worldgen-terrain`, `gemini-flash-next`)
- **Refs:** #736, #2219
- **Branch:** `antigravity/perf-wasm-worldgen-braided-delta-kernel`

## What Was Done

1. **Zero-import WAT/WASM terrain kernel (`packages/worldgen/src/generators/braided-delta-wasm/`):**
   - `braided-delta-kernel.wat` (`<= 4,096 B` compiled: **`4,031 B`**, `0` WASM imports, static `2`-page / `128 KiB` linear memory with `0` `memory.grow`):
     - Embeds deterministic xxHash32 two-lane lattice hashing, quintic fade, smoothstep, floored unit-modulo `$floorMod1`, periodic wrapping `$wrapPeriod`, fdlibm/Cody-Waite trigonometric reduction `$dsin`/`$dcos`, and a column-separable `$accumField` computing `macroFbm` (`3` builder octaves) and `localDetail` (`safeOct` octaves) across all `67x67` samples.
     - Computes alluvial floodplain masks, dual braided channels, meandering oxbow cutoffs, channel/oxbow beds, `f32` tile heights, exact `f64` `minH`/`maxH`, and `65x65` `u8` material IDs directly inside linear memory.
   - `build.ts` + `braided-delta-kernel.wasm` + `bytes.ts`: compiles `.wat` -> `.wasm` with `wat2wasm`, validates `<= 4,096 B` and `0` imports, emits `BRAIDED_DELTA_KERNEL_WASM_B64`, and supports `--check`.
   - `runtime.ts`: decodes `BRAIDED_DELTA_KERNEL_WASM_B64` with a pure-JS `B64_LUT` (`0` `atob`/`Buffer`), caches compiled module, gradient tables, `h0` octave seeds, and pre-allocated views, copies independent `Float32Array` & `Uint8Array` buffers per call, and falls back transparently to TS when `WebAssembly` is unavailable or inputs exceed safe coordinate/period bounds.
2. **Minimal generator hook (`packages/worldgen/src/generators/braided-delta-v1.ts`):**
   - Wired `evalBraidedDeltaTileWasm` inside `deltaGenerateTile` with fallback to the existing TS loop.
3. **Verification (`packages/worldgen/src/generators/braided-delta-wasm/wasm.test.ts`):**
   - Verified `0`-ULP `Float32Array` & `Uint8Array` parity (`Uint32Array` bit-exact) and `<= 1e-12` `minH`/`maxH` parity across open rings (`small`, `bishop`, `great`), `s = 0 / C` seams, shoals, oxbows, bluffs, closed cylinders (including non-PoT `L7 ts = 2`), `-0`, `RangeError` on non-finite coordinates, `NaN radiusM`, zero-octave fallback, buffer independence, `WebAssembly === undefined` pure-TS fallback, static `0`-`memory.grow` / `<= 4,096 B` invariants, and `build.ts --check`.

## Measurements

- **L0 tile (`measureBudget`, `@arcward/perfkit`, `braided-delta-wasm/wasm.test.ts`):**
  - WASM: `0.509 ms` (`normalisedMs = 0.509 ms`, `factor = 1.00`) vs TS baseline `8.305 ms` (~**`16.3x`** speedup; real budget `2 ms`, Rule-9 `10x` CI cap `20 ms`).
- **Existing `karst-delta.test.ts` L0 tile:** `braided-delta-v1 L0 tile: 0.54 ms` (`runner factor 1.25`).
- **Checks run (`packages/worldgen/src/generators/braided-delta-wasm/`):**
  - `node packages/worldgen/src/generators/braided-delta-wasm/build.ts --check` (`4,031 B <= 4,096 B`)
  - `pnpm exec biome check packages/worldgen/src/generators/braided-delta-v1.ts packages/worldgen/src/generators/braided-delta-wasm/ docs/log/2026-12-09-perf-wasm-worldgen-braided-delta-kernel.md` (`0` issues)
  - `pnpm --filter @arcward/worldgen exec tsc --noEmit` (`0` errors)
  - `pnpm --filter @arcward/worldgen exec vitest run --project node` (`88 passed | 1 skipped (89)` files — pre-existing skip in `src/overview/picture.test.ts`; `472 passed | 1 skipped (473)` tests; `braided-delta-wasm/wasm.test.ts` `5/5` PASS, `karst-delta.test.ts` `3/3` PASS)
  - `node tools/check/src/cli.ts` (`16/16` checks PASS)
  - `pnpm --filter @arcward/web run build` (`1826` modules transformed, built in `1.20s`)
