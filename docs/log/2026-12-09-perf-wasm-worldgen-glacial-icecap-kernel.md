# 2026-12-09 — `perf-wasm-worldgen-glacial-icecap-kernel` (Refs #736)

Tool / Model: `[antigravity gemini-flash-next]` (`worldgen-terrain`)

## What was built

Hand-written `f64` WebAssembly tile kernel (`glacial-icecap-kernel`) for `glacial-icecap-v1` under `packages/worldgen/src/generators/glacial-icecap-wasm/`, plus minimal wiring in `packages/worldgen/src/generators/glacial-icecap-v1.ts`:

- `packages/worldgen/src/generators/glacial-icecap-wasm/glacial-icecap-kernel.wat` & compiled `glacial-icecap-kernel.wasm` (**2,380 bytes**, <= 4,096 B, 0 imports, 2 static linear memory pages = 131,072 B).
- `packages/worldgen/src/generators/glacial-icecap-wasm/build.ts` — builds `.wasm` + `bytes.ts` base64 constant via `wat2wasm` (supports `--check` freshness verification; `resolveWat2Wasm()` exported for guarded tests).
- `packages/worldgen/src/generators/glacial-icecap-wasm/bytes.ts` — generated `GLACIAL_ICECAP_KERNEL_WASM_B64` literal.
- `packages/worldgen/src/generators/glacial-icecap-wasm/runtime.ts` — pure-JS `B64_LUT` decoder (`atob`-free), `WebAssembly === undefined` / invalid-input / non-finite fallback to `null` (pure TS fallback), octave `h0` caching (`TERRAIN_OCTAVES = 12`), and standalone output buffer copies (`Float32Array` + `Uint8Array`).
- `packages/worldgen/src/generators/glacial-icecap-wasm/wasm.test.ts` — checks `.wasm` <= 4,096 B, 0 imports, `Memory(initial=2, max=2)`, `build.ts --check` when `wat2wasm` is installed, automatic pure-TS fallback when `WebAssembly === undefined`, exact `Object.is` (0-ULP, `-0`, `NaN`) parity across `small`/`bishop`/`great` (`s = 0` and `s = C`) and O'Neill cylinders (`islandThree`, `rama`), and `@arcward/perfkit` `measureBudget` Rule-9 `10x` `normalisedMs` cap (no speedup-ratio assertion, no raw `performance.now()`).
- `packages/worldgen/src/generators/glacial-icecap-v1.ts` — calls `evalGlacialIcecapTileWasm(...)` when available in `icecapGenerateTile`, leaving `const wrappedTs = floorMod(ts, tilesAtLevel);` untouched for conflict-free merge compatibility.

## Measurements & Checks

- `.wasm` binary size: `2,380 bytes` (`<= 4,096 B`).
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/generators/` — `9 passed (34 tests)`.
  - `[glacial-icecap-wasm] L0 tile: wasm=0.196 ms (norm=0.196 ms, factor=1.00) vs ts=8.017 ms (~40.9x info; real budget 2 ms, Rule-9 10x cap 20 ms)`
  - `glacial-icecap-v1 L0 tile: 0.18 ms after runner factor 1.00 (real budget 20 ms)` (in `dunes-icecap.test.ts`)
- Final pre-push verification (`node packages/worldgen/src/generators/glacial-icecap-wasm/build.ts --check`, `biome check`, `@arcward/worldgen tsc --noEmit`, `vitest`, `node tools/check/src/cli.ts`, `pnpm --filter @arcward/web build`) run after rebasing onto `origin/main`.
