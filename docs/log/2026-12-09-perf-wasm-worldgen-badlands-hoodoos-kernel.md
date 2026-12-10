# Session log: badlands-hoodoos-v1 WAT/WASM terrain kernel (#736, #2219)

- **Tool / Model:** Antigravity (`[antigravity gemini-flash-next]`)
- **Date:** 2026-12-09
- **Branch:** `antigravity/perf-wasm-worldgen-badlands-hoodoos-kernel`
- **Issue / Task:** `#9208` Step 3 pivot (`Refs #736, #2219`, `#9303`) — WAT/WASM acceleration for `packages/worldgen/src/generators/badlands-hoodoos-v1.ts` after `subsun-glint` measured `0.59x–0.65x` (`< 1.2x` gate)

## Summary of Changes

1. **WAT/WASM kernel & build tooling (`packages/worldgen/src/generators/badlands-hoodoos-wasm/`):**
   - Authored `badlands-hoodoos-kernel.wat` (`3,701 B <= 4,096 B`), compiled with `wat2wasm` into `badlands-hoodoos-kernel.wasm`, and base64-embedded into `bytes.ts` via `build.ts` (`--check` supported).
   - Zero WASM imports, static 2-page memory `(memory (export "mem") 2 2)` (`131,072 B`, `0` `memory.grow` ops).
   - Evaluates the full `67 x 67` (`4,489` heights, `minH`/`maxH`) and `65 x 65` (`4,225` materials) `badlands-hoodoos-v1` tile inside `evalBadlandsHoodoosTile`:
     - Reuses separable `67 x 67` `fbm2` / `ridged2` noise passes (`macroFbm`, `screeRipple`, `ridgeField`), keeping `COL_PREP[0..66]` intact after the 1-octave `ridgeField` pass so `broadFbm` evaluates inline via `$perlinCell` with zero extra `67 x 67` heap/page buffers (`124,161 B <= 131,072 B`).
     - Includes fdlibm 64-bit `$dtrig` (`$dsin` / `$dcos`) for bounded tile phase angles (`rowTinajaU + macroFbm * 2.0` and `smoothStrataSteps`).
   - Runtime (`runtime.ts`) decodes base64 via a pure-JS `Int16Array(128)` `B64_LUT` (`0` `atob`/`Buffer` references), initializes per-seed octave start hashes (`builderSeed`, `fbmSeed`, `(builderSeed + 233) >>> 0`, `ridgedSeed`) once per seed change, validates all coordinate/period invariants, and falls back transparently to pure TS when `WebAssembly` is undefined or `WebAssembly.Module` throws.
2. **Generator hook (`packages/worldgen/src/generators/badlands-hoodoos-v1.ts`):**
   - Wired `evalBadlandsHoodoosTileWasm(...)` into `badlandsGenerateTile`, preserving `badlandsHeightAt`, `badlandsMaterialAt`, `badlandsSampleCoarse`, `badlandsGenerateOverview`, `badlandsGroundFor`, and pure-TS fallback untouched.
3. **Tests (`packages/worldgen/src/generators/badlands-hoodoos-wasm/wasm.test.ts`):**
   - Verifies `.wasm` byte cap (`<= 4,096 B`), `0` imports, static 2-page memory, `0` `memory.grow`, `atob`/`Buffer`-free runtime/generator sources, and `build.ts --check` parity (`resolveWat2Wasm() !== null` guard).
   - Verifies pure-TS fallback when `WebAssembly` is `undefined` or `WebAssembly.Module` throws.
   - Verifies `0`-ULP `Uint32Array` parity for `heights`, exact `Uint8Array` parity for `material`, and `<= 1e-12` parity for `minH`/`maxH` across open rings (`small`, `bishop`, `great`), seam wraps (`s = 0 / C`, `-1`, `tilesAround0`), coarse LODs (`L1..L12`), submerged tinaja pools (`water`), sandstone benches/hoodoos (`rock`), flats (`sand`), closed cylinders (incl. non-PoT `L7 ts = 2`), `-0` coordinates, multi-ring seed switches, and output buffer independence.
   - Verifies Rule-9 `@arcward/perfkit` `measureBudget` (`< 20 ms` real budget, `< 200 ms` `10x` CI cap).

## Measurements & Verification

- `node packages/worldgen/src/generators/badlands-hoodoos-wasm/build.ts --check`: `badlands-hoodoos-kernel.wasm: 3701 bytes (<= 4096)` PASS
- `pnpm exec biome check`: PASS (`0` fixes needed)
- `pnpm --filter @arcward/worldgen exec tsc --noEmit`: PASS (`0` errors)
- `pnpm --filter @arcward/worldgen exec vitest run src/generators/badlands-hoodoos-wasm/wasm.test.ts src/generators/badlands-lagoons.test.ts`: **`2/2` files, `9/9` tests PASS**:
  - `badlands-hoodoos-wasm/wasm.test.ts`: `[badlands-hoodoos-wasm] L0 tile: wasm=0.354 ms (norm=0.354 ms, factor=1.00) vs ts=5.015 ms (~14.2x info; real budget 20 ms, Rule-9 10x cap 200 ms)`
  - `badlands-lagoons.test.ts`: `badlands-hoodoos-v1 L0 tile: 0.34 ms after runner factor 1.00 (real budget 20 ms)`
- `pnpm --filter @arcward/worldgen test`: **`112` passed | `1` pre-existing skipped (`src/overview/picture.test.ts`) (`113` files), `517` passed | `1` skipped (`518` tests)**
- `node tools/check/src/cli.ts`: **`17/17` guards PASS**
- `pnpm --filter @arcward/tool-check test`: **`10/10` files, `68/68` tests PASS**
- `pnpm --filter @arcward/web run build`: PASS (`built in 1.31s`)
- `#8544` IP cleanliness grep: clean (`0` hits)
