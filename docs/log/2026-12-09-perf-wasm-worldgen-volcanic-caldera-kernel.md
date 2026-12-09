# 2026-12-09 — `perf-wasm-worldgen-volcanic-caldera-kernel` (Refs #736)

Tool / Model: `[antigravity gemini-flash-next]` (`worldgen-terrain`)

## What was built

Hand-written `f64` WebAssembly tile kernel (`volcanic-caldera-kernel`) for `volcanic-caldera-v1` under `packages/worldgen/src/generators/volcanic-caldera-wasm/`, plus minimal wiring in `packages/worldgen/src/generators/volcanic-caldera-v1.ts`:

- `packages/worldgen/src/generators/volcanic-caldera-wasm/volcanic-caldera-kernel.wat` & compiled `volcanic-caldera-kernel.wasm` (**3,276 bytes**, <= 4,096 B, 0 imports, 2 static linear memory pages = 131,072 B).
- `packages/worldgen/src/generators/volcanic-caldera-wasm/build.ts` — builds `.wasm` + `bytes.ts` base64 constant via `wat2wasm` (`resolveWat2Wasm()` exported for guarded `--check` tests).
- `packages/worldgen/src/generators/volcanic-caldera-wasm/bytes.ts` — generated `VOLCANIC_CALDERA_KERNEL_WASM_B64` literal.
- `packages/worldgen/src/generators/volcanic-caldera-wasm/runtime.ts` — pure-JS `B64_LUT` decoder (`atob`-free), `WebAssembly === undefined` / range-guard pure-TS fallback, cached octave `h0` (`TERRAIN_OCTAVES = 12`) + cached `(cellsS, bandPhase)` 3x3 Voronoi cell table (`<= 20 * 6 = 120` cells), and standalone `Float32Array` + `Uint8Array` buffer copies.
- `packages/worldgen/src/generators/volcanic-caldera-wasm/wasm.test.ts` — verifies `.wasm` <= 4,096 B, 0 imports, static `2`-page memory, `wat2wasm`-guarded `build.ts --check`, `WebAssembly === undefined` fallback, exact `Object.is` (0-ULP) parity across `small`/`bishop`/`great` (`s = 0` and `s = C`, levels 0..12) and O'Neill cylinders (`islandThree`, `L7 ts=2`, `rama`, `-0`, `NaN`), and Rule-9 `10x` `@arcward/perfkit` `measureBudget`.
- `packages/worldgen/src/generators/volcanic-caldera-v1.ts` — calls `evalVolcanicCalderaTileWasm(...)` when available in `calderaGenerateTile`, preserving `const wrappedTs = ctx.tilesAround0 % step === 0 ? floorMod(ts, ctx.tilesAround0 / step) : ts;`.

## Measurements & Checks

- `.wasm` binary size: `3,276 bytes` (`<= 4,096 B`).
- `[volcanic-caldera-wasm] L0 tile: wasm=0.429 ms (norm=0.429 ms, factor=1.00) vs ts=13.213 ms (~30.8x info; real budget 2 ms, Rule-9 10x cap 20 ms)`
- `volcanic-caldera-v1 L0 tile: 0.47 ms after runner factor 1.00 (real budget 20 ms)`
- Final pre-push verification (`build.ts --check`, `biome check`, `@arcward/worldgen tsc --noEmit`, `vitest --project node src/generators/`, `node tools/check/src/cli.ts`, `pnpm --filter @arcward/web build`) run on rebased HEAD.
