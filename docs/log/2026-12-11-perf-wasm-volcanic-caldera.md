# 2026-12-11 — Zero-Import `<= 4 KiB` 0-ULP WAT/WASM Tile Kernel for `volcanic-caldera-v1` (`Refs #736, #2219`)

**Tool / Model:** `[antigravity auto]` (`worldgen-terrain`)
**Branch:** `antigravity/perf-wasm-volcanic-caldera`

## Summary

Added a zero-import, static 2-page (`128 KiB`, `0` `memory.grow`), `3,907 B` (`<= 4,096 B`) hand-written WAT/WASM tile kernel (`packages/worldgen/src/generators/volcanic-caldera-wasm/`) for `volcanic-caldera-v1` (previously `11.68–15.70 ms/tile` L0 in pure TypeScript).

All `67×67` heights (`Float32Array` `Uint32Array` bit-compare), `minH`/`maxH`, and `65×65` materials achieve **0-ULP bit-exact parity** with the retained pure-TS fallback across open rings (`small`, `bishop`, `great`), `s = 0 / C` seams, collapsed caldera rims, sunken crater lakes, geothermal shelves, edge lifts, closed O'Neill cylinders (`islandThree` + end-cap lift), and non-PoT coarse LODs (`L7 ts = 2`), while accelerating L0 tile generation from **`15.700 ms -> 0.436 ms` (`~36×` speedup)**. Because `volcanic-caldera-v1` is lazy-loaded (`#4794`), bare-`/` cold-boot bundle size impact is `0 B`.

## Architecture (`packages/worldgen/src/generators/volcanic-caldera-wasm/`)

- **`volcanic-caldera-kernel.wat` / `.wasm` (`3,907 B <= 4,096 B`, `0` imports, `(memory (export "mem") 2 2)`):**
  - Precomputes the bounded ring-wide caldera cell table (`6 × <=20 = <=120` cells: `jx`, `jy`, `rimRadius` via `@arcward/detmath` `dsin`/`dcos`) into `CELL_TBL` (`2,880 B`) cached on `(cellsS, builderBandPhase)`, eliminating all trig from the inner loop with exact 0-ULP values.
  - Implements exact Veltkamp-splitting `$dhypot` matching `packages/detmath/src/hypot.ts` bit-for-bit inside the compact-support `3×3` caldera cell blend.
  - Evaluates separable `macroFbm` (`BUF_A`), `fbmLocal` (`BUF_B`), and `ridgeLocal` (`BUF_C`) with per-octave column `hx0`/`hx1` prep and per-row 4-corner gradient caching, then aliases `OUT_HEIGHTS` (`f32`) in-place over `BUF_A`, tracks `minH`/`maxH`, and classifies `65×65` `OUT_MAT`.
- **`runtime.ts`:** Pure-TS `atob`/`Buffer`-free base64 loader, lazy synchronous `new WebAssembly.Module` compilation, finite/period/cell-count guards, per-seed `h0` & `(cellsS, bandPhase)` table caches, and transparent pure-TS fallback (`setVolcanicCalderaWasmDisabledForTest` / `resetVolcanicCalderaWasmForTest`).
- **`build.ts` + `bytes.ts`:** Reproducible `wat2wasm` build & `--check` verifier.
- **`wasm.test.ts`:** Binary cap / 0-import / static-2-page / `atob`/`Buffer`-free / `build.ts --check` tests, 0-ULP open-ring & cylinder differential parity tests, multi-ring `CELL_TBL` re-sync & buffer isolation tests, guards & missing-`WebAssembly` fallback tests, and Rule-9 `measureBudget` check.

## Measurements & Verification (Node v25.3.0, Apple Silicon)

- **`volcanic-caldera-kernel.wasm` size:** `3,907 B <= 4,096 B` (`0` imports, `2` static pages = `131,072 B`).
- **L0 tile performance (`@arcward/perfkit` `measureBudget`, `presets.small`):**
  - Retained pure-TS: **`15.700 ms`**
  - WAT/WASM kernel: **`0.436 ms`** (`0.436 ms` normalized, `factor = 1.00`, **`~36.0×` speedup**; `caldera-atoll.test.ts`: `11.68 ms -> 0.40 ms` vs `20 ms` real budget).
- **Automated tests & checks:**
  - `node --experimental-strip-types packages/worldgen/src/generators/volcanic-caldera-wasm/build.ts --check`: PASS.
  - `src/generators/volcanic-caldera-wasm/wasm.test.ts --repeats 5` + `src/generators/caldera-atoll.test.ts`: PASS (`0` bit diffs).
  - Off-GPU `pnpm check --browser=none`: recorded on push; full uncached `[chromium-slot]` `pnpm check` queued alongside `PR #5033` + `PR #5040`.
