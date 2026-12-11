# 2026-12-11 — Zero-Import `<= 4 KiB` 0-ULP WAT/WASM Tile Kernel for `basalt-columns-v1` (`Refs #736, #2219`)

**Tool / Model:** `[antigravity auto]` (`worldgen-terrain`)
**Branch:** `antigravity/perf-wasm-basalt-columns`

## Summary

Added a zero-import, static 2-page (`128 KiB`, `0` `memory.grow`), `2,772 B` (`<= 4,096 B`) hand-written WAT/WASM tile kernel (`packages/worldgen/src/generators/basalt-columns-wasm/`) for `basalt-columns-v1` (previously `8.51–14.68 ms/tile` L0 in pure TypeScript).

All `67×67` heights (`Float32Array` `Uint32Array` bit-compare), `minH`/`maxH`, and `65×65` materials achieve **0-ULP bit-exact parity** with the retained pure-TS fallback across open rings (`small`, `bishop`, `great`), `s = 0 / C` seams, sheltered coves, 4-tier stepped basalt headlands, offshore sea-stacks, moorland plateaus, closed O'Neill cylinders (`islandThree`), and non-PoT coarse LODs (`L7 ts = 2`), while accelerating L0 tile generation from **`14.675 ms -> 0.260 ms` (`~56.5×` speedup)**. Because `basalt-columns-v1` is lazy-loaded (`#4794`), bare-`/` cold-boot bundle size impact is `0 B`.

## Architecture (`packages/worldgen/src/generators/basalt-columns-wasm/`)

- **`basalt-columns-kernel.wat` / `.wasm` (`2,772 B <= 4,096 B`, `0` imports, `(memory (export "mem") 2 2)`):**
  - Precomputes per-column headland wave (`colCoastWave` via `@arcward/detmath` `dsin`/`dcos`), `colMacroX`, `colLx`, and `colSx` once per tile.
  - Evaluates `macroFbm` -> `BUF_A`; when `localOct > 0`, evaluates 1-octave `stackRidge` -> `BUF_B` and `stackFbm` -> `BUF_C`, collapses `stackField = stackRidge * 0.58 + (stackFbm * 0.5 + 0.5) * 0.42` into `BUF_C`, then evaluates `detailFbm` -> `BUF_B` using per-octave column `hx0`/`hx1` prep and per-row 4-corner gradient caching.
  - Combines stepped columnar shelves, sea-stack masks, and cove seabeds, writes `f32` heights in-place (aliasing `BUF_A`), tracks `minH`/`maxH`, and classifies `65×65` `OUT_MAT`.
- **`runtime.ts`:** Pure-TS `atob`/`Buffer`-free base64 loader, lazy synchronous `new WebAssembly.Module` compilation, finite/period guards, per-seed `h0` caching, and transparent pure-TS fallback (`setBasaltColumnsWasmDisabledForTest` / `resetBasaltColumnsWasmForTest`).
- **`build.ts` + `bytes.ts`:** Reproducible `wat2wasm` build & `--check` verifier.
- **`wasm.test.ts`:** Binary cap / 0-import / static-2-page / `atob`/`Buffer`-free / `build.ts --check` tests, 0-ULP open-ring & cylinder differential parity tests, multi-ring & buffer isolation tests, guards & missing-`WebAssembly` fallback tests, and Rule-9 `measureBudget` check.

## Measurements & Verification (Node v25.3.0, Apple Silicon)

- **`basalt-columns-kernel.wasm` size:** `2,772 B <= 4,096 B` (`0` imports, `2` static pages = `131,072 B`).
- **L0 tile performance (`@arcward/perfkit` `measureBudget`, `presets.small`):**
  - Retained pure-TS: **`14.675 ms`**
  - WAT/WASM kernel: **`0.260 ms`** (`0.193 ms` normalized, `factor = 1.34`, **`~56.5×` speedup**; `mesa-basalt.test.ts`: `8.51 ms -> 0.22 ms` vs `20 ms` real budget).
- **Automated tests & checks:**
  - `node --experimental-strip-types packages/worldgen/src/generators/basalt-columns-wasm/build.ts --check`: PASS.
  - `src/generators/basalt-columns-wasm/wasm.test.ts --repeats 5` + `src/generators/mesa-basalt.test.ts`: PASS (`0` bit diffs).
  - Off-GPU `pnpm check --browser=none`: recorded on push; full uncached `[chromium-slot]` `pnpm check` queued.
