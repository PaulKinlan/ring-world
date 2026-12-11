# 2026-12-11 — Zero-Import `<= 4 KiB` 0-ULP WAT/WASM Tile Kernel for `alpine-fjord-v1` (`Refs #736, #2219`)

**Tool / Model:** `[antigravity auto]` (`worldgen-terrain`)
**Branch:** `antigravity/perf-wasm-alpine-fjord`

## Summary

Added a zero-import, static 2-page (`128 KiB`, `0` `memory.grow`), `2,698 B` (`<= 4,096 B`) hand-written WAT/WASM tile kernel (`packages/worldgen/src/generators/alpine-fjord-wasm/`) for `alpine-fjord-v1` (previously `11.16–15.40 ms/tile` L0 in pure TypeScript).

All `67×67` heights (`Float32Array` `Uint32Array` bit-compare), `minH`/`maxH`, and `65×65` materials achieve **0-ULP bit-exact parity** with the retained pure-TS fallback across open rings (`small`, `bishop`, `great`), `s = 0 / C` seams, deep U-shaped fjord inlets, coastal sea sounds, hanging glacial tarns, alpine snowlines, rim foothills, closed O'Neill cylinders (`islandThree` + end-cap lift), and non-PoT coarse LODs (`L7 ts = 2`), while accelerating L0 tile generation from **`15.401 ms -> 0.288 ms` (`~53.5×` speedup)**. Because `alpine-fjord-v1` is lazy-loaded (`#4794`), bare-`/` cold-boot bundle size impact is `0 B`.

## Architecture (`packages/worldgen/src/generators/alpine-fjord-wasm/`)

- **`alpine-fjord-kernel.wat` / `.wasm` (`2,698 B <= 4,096 B`, `0` imports, `(memory (export "mem") 2 2)`):**
  - Precomputes all separable per-column (`colSNorm`, `colMacroX`, `colLx`, `colSoundWave`, `colCirqueCosS`) and per-row (`rowUNorm`, `rowMacroY`, `rowLy`, `rowWarp`, `rowArmReach`, `rowEdgeLift`, `rowCirqueCosU`, `rowSnowLine`) terms once per tile via `@arcward/detmath` (`dsin`/`dcos`/`smoothstep`), eliminating all trig from the inner loop with exact 0-ULP inputs.
  - Implements exact `$floorMod1` matching `packages/core/src/coords.ts` `floorMod(a, 1)` bit-for-bit.
  - Evaluates separable `macroFbm` (`BUF_A`), `fbmLocal` (`BUF_B`), and `ridgeLocal` (`BUF_C`) with per-octave column `hx0`/`hx1` prep and per-row 4-corner gradient caching, then aliases `OUT_HEIGHTS` (`f32`) in-place over `BUF_A`, tracks `minH`/`maxH`, and classifies `65×65` `OUT_MAT`.
- **`runtime.ts`:** Pure-TS `atob`/`Buffer`-free base64 loader, lazy synchronous `new WebAssembly.Module` compilation, finite/period guards, per-seed `h0` caching, and transparent pure-TS fallback (`setAlpineFjordWasmDisabledForTest` / `resetAlpineFjordWasmForTest`).
- **`build.ts` + `bytes.ts`:** Reproducible `wat2wasm` build & `--check` verifier.
- **`wasm.test.ts`:** Binary cap / 0-import / static-2-page / `atob`/`Buffer`-free / `build.ts --check` tests, 0-ULP open-ring & cylinder differential parity tests, multi-ring & buffer isolation tests, guards & missing-`WebAssembly` fallback tests, and Rule-9 `measureBudget` check.

## Measurements & Verification (Node v25.3.0, Apple Silicon)

- **`alpine-fjord-kernel.wasm` size:** `2,698 B <= 4,096 B` (`0` imports, `2` static pages = `131,072 B`).
- **L0 tile performance (`@arcward/perfkit` `measureBudget`, `presets.small`):**
  - Retained pure-TS: **`15.401 ms`**
  - WAT/WASM kernel: **`0.288 ms`** (`0.288 ms` normalized, `factor = 1.00`, **`~53.5×` speedup**; `fjord-garden.test.ts`: `11.16 ms -> 0.15 ms` normalized vs `20 ms` real budget).
- **Automated tests & checks:**
  - `node --experimental-strip-types packages/worldgen/src/generators/alpine-fjord-wasm/build.ts --check`: PASS.
  - `src/generators/alpine-fjord-wasm/wasm.test.ts --repeats 5` + `src/generators/fjord-garden.test.ts`: PASS (`0` bit diffs).
  - Off-GPU `pnpm check --browser=none`: recorded on push; full uncached `[chromium-slot]` `pnpm check` queued alongside `PR #5033` + `PR #5040` + `PR #5045`.
