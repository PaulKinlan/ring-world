# 2026-12-11 — Zero-Import `<= 4 KiB` 0-ULP WAT/WASM Tile Kernel for `canyon-rift-v1` (`Refs #736, #2219`)

**Tool / Model:** `[antigravity auto]` (`worldgen-terrain`)
**Branch:** `antigravity/perf-wasm-canyon-rift`

## Summary

Added a zero-import, static 2-page (`128 KiB`, `0` `memory.grow`), `2,746 B` (`<= 4,096 B`) hand-written WAT/WASM tile kernel (`packages/worldgen/src/generators/canyon-rift-wasm/`) for `canyon-rift-v1` — previously the slowest remaining pure-TypeScript pluggable world generator (`14.99 ms/tile` L0).

All heights (`Float32Array` `Uint32Array` bit-compare), `minH`/`maxH`, and `65×65` materials achieve **0-ULP bit-exact parity** with the retained pure-TS fallback across open rings (`small`, `bishop`, `great`), `s = 0 / C` wrap seams, rim walls, terraced canyon walls, chasm rivers, closed O'Neill cylinders (`island-three` + end-cap escarpments), and non-PoT coarse LODs (`L7 ts = 2`), while accelerating L0 tile generation from **`14.994 ms -> 0.314 ms` (`47.7×` speedup)**. Because `canyon-rift-v1` is lazy-loaded (`#4794`), bare-`/` cold-boot bundle size impact is `0 B`.

## Architecture (`packages/worldgen/src/generators/canyon-rift-wasm/`)

- **`canyon-rift-kernel.wat` / `.wasm` (`2,746 B <= 4,096 B`, `0` imports, `(memory (export "mem") 2 2)`):**
  - Precomputes per-column `(hx0, hx1, tx, sx, u)` once per octave and caches the 4 corner gradients in locals across adjacent columns sharing the same lattice cell (eliminating >90% of gradient hashes on coarse octaves `0..6`, bit-exact 0-ULP).
  - Evaluates Pass-1 `plateauWave` (3-oct `fbm2`, gain `0.48`), `primaryField` (3-oct `fbm2`, gain `0.5`), and `tribField` (3-oct `fbm2` at `2×` coords/period, gain `0.5`) into `BUF_A/B/C`, collapses them into `terracedM` in `BUF_A` (`applyGeologicalTerraces`), freeing `BUF_B/C` for optional Pass-2 `localFbm` + `localRidged` (`octaves = 0..12`), then writes final `f32` heights in-place (aliasing `BUF_A`), `minH`/`maxH`, and `65×65` `OUT_MAT`.
- **`runtime.ts`:** Pure-TS `atob`/`Buffer`-free base64 loader, lazy synchronous `new WebAssembly.Module` compilation, coordinate/period/non-finite guards, per-seed `h0` caching, and transparent pure-TS fallback (`setCanyonRiftWasmDisabledForTest` / `resetCanyonRiftWasmForTest`).
- **`build.ts` + `bytes.ts`:** Reproducible `wat2wasm` build & `--check` verifier.
- **`wasm.test.ts`:** Binary cap / 0-import / static-2-page / `atob`/`Buffer`-free / `build.ts --check` tests, 0-ULP open-ring & cylinder differential parity tests, multi-ring & buffer isolation tests, non-finite & missing-`WebAssembly` fallback tests, and Rule-9 `measureBudget` check.

## Measurements & Verification (Node v25.3.0, Apple Silicon)

- **`canyon-rift-kernel.wasm` size:** `2,746 B <= 4,096 B` (`0` imports, `2` static pages = `131,072 B`).
- **L0 tile performance (`@arcward/perfkit` `measureBudget`, `presets.small`):**
  - Retained pure-TS: **`14.994 ms`**
  - WAT/WASM kernel: **`0.314 ms`** (`0.314 ms` normalized, `factor = 1.00`, **`~47.7×` speedup**; `archipelago-canyon.test.ts`: `14.91 ms -> 0.40 ms` vs `20 ms` real budget).
- **Automated tests & checks:**
  - `node --experimental-strip-types packages/worldgen/src/generators/canyon-rift-wasm/build.ts --check`: PASS.
  - `src/generators/canyon-rift-wasm/wasm.test.ts --repeats 5` + `src/generators/archipelago-canyon.test.ts`: PASS (`0` bit diffs).
  - Off-GPU `pnpm check --browser=none`: recorded on push; full uncached `[chromium-slot]` `pnpm check` queued behind `PR #5033`.
