# 2026-12-09 — `perf-wasm-worldgen-coral-atoll-kernel` (Refs #736)

Tool / Model: `[antigravity gemini-flash-next]` (`worldgen-terrain`)

## What was built

Hand-written `f64` WebAssembly tile kernel (`coral-atoll-kernel`) for `coral-atoll-v1` under `packages/worldgen/src/generators/coral-atoll-wasm/`, plus minimal wiring in `packages/worldgen/src/generators/coral-atoll-v1.ts`:

- `packages/worldgen/src/generators/coral-atoll-wasm/coral-atoll-kernel.wat` & compiled `coral-atoll-kernel.wasm` (**2,848 bytes**, <= 4,096 B, 0 imports, 2 static linear memory pages = 131,072 B).
- `packages/worldgen/src/generators/coral-atoll-wasm/build.ts` — builds `.wasm` + `bytes.ts` base64 constant via `wat2wasm` (`resolveWat2Wasm()` exported for guarded `--check` tests).
- `packages/worldgen/src/generators/coral-atoll-wasm/bytes.ts` — generated `CORAL_ATOLL_KERNEL_WASM_B64` literal.
- `packages/worldgen/src/generators/coral-atoll-wasm/runtime.ts` — pure-JS `B64_LUT` decoder (`atob`-free), `WebAssembly === undefined` / range-guard pure-TS fallback, cached octave `h0` (`TERRAIN_OCTAVES = 12`) + cached `(cellsS, bandPhase)` 3x3 Voronoi cell table (`<= 24 * 6 = 144` cells), and standalone `Float32Array` + `Uint8Array` buffer copies.
- `packages/worldgen/src/generators/coral-atoll-wasm/wasm.test.ts` — verifies `.wasm` <= 4,096 B, 0 imports, static `2`-page memory, `wat2wasm`-guarded `build.ts --check`, `WebAssembly === undefined` fallback, exact `Object.is` (0-ULP) parity across `small`/`bishop`/`great` (`s = 0` and `s = C`, levels 0..12) and O'Neill cylinders (`islandThree`, `L7 ts=2`, `rama`, `-0`, `NaN`), and Rule-9 `10x` `@arcward/perfkit` `measureBudget`.
- `packages/worldgen/src/generators/coral-atoll-v1.ts` — calls `evalCoralAtollTileWasm(...)` when available in `atollGenerateTile`, preserving `const wrappedTs = ctx.tilesAround0 % step === 0 ? floorMod(ts, ctx.tilesAround0 / step) : ts;`.

## Measurements & Checks

- `.wasm` binary size: `2,848 bytes` (`<= 4,096 B`).
- `[coral-atoll-wasm] L0 tile: wasm=0.192 ms (norm=0.192 ms, factor=1.00) vs ts=8.046 ms (~41.9x info; real budget 2 ms, Rule-9 10x cap 20 ms)`
- `coral-atoll-v1 L0 tile: 0.24 ms after runner factor 1.00 (real budget 20 ms)`
- Final pre-push verification (`build.ts --check`, `biome check`, `@arcward/worldgen tsc --noEmit`, `vitest --project node src/generators/`, `node tools/check/src/cli.ts`, `pnpm --filter @arcward/web build`) run on rebased HEAD.
