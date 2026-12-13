# 2026-12-13 — Bound all 26 unbounded `@arcward/worldgen` WASM linear memories (`#5829`)

Author: `[antigravity gemini-4-hydrogen]`
Issue: `#5829`

## Summary

Audited all 68 `.wat`/`.wasm` modules in `packages/worldgen/src/` and replaced all **26 unbounded linear memory declarations** (`26 -> 0`) with explicit upper page caps `(memory ... N M)` while trimming provably unused initial pages and preserving `<= 4,096 B` binary sizes and zero-import guarantees (`61/68` zero-import modules).

## Changes

- **22 static fixed-memory kernels (`watGrow=false`, `tsGrow=false`):**
  - Trimmed 2 oversized initial page declarations (`-2` pages / `-128 KiB`):
    - `fauna/wasm/fauna-place-kernel.wat`: `2` -> `1 1` (documented layout `0..13,483 B < 64 KiB`, saved `64 KiB`).
    - `life/tree-of-life/wasm/lineage-kernel.wat`: `2` -> `1 1` (max offset `0x2A00 + 32*48 = 12,288 B < 64 KiB`, saved `64 KiB`).
  - Bounded exact static footprints (`N N`): `context-kernel.wat` (`1 1`), `archipelago-kernel.wat` (`2 2`), `braided-delta-kernel.wat` (`2 2`), `cloud-forest-kernel.wat` (`2 2`), `fist-of-god-kernel.wat` (`2 2`), `karst-towers-kernel.wat` (`2 2`), `placement-noise.wat` (`1 1`), `placement-pass1.wat` (`4 4`), `frond-kernel.wat` (`4 4`), `shapes-kernel.wat` (`4 4`), `assemblage-kernel.wat` (`1 1`), `species-kernel.wat` (`2 2`), `life-pass2-kernel.wat` (`9 9`), `glyphs-kernel.wat` (`1 1`), `sites-kernel.wat` (`1 1`), `overview-kernel.wat` (`2 2`), `telescope-base-kernel.wat` (`5 5`), `telescope-compose-kernel.wat` (`2 2`), `water-ground-kernel.wat` (`4 4`), `point-kernel.wat` (`1 1`).
- **4 dynamic `.grow()` kernels (all with `try/catch` TS fallback):**
  - `ecology/wasm/ecology-step-kernel.wat`: `8` -> `8 512` (`32 MiB` cap matching `MAX_WASM_BYTES`).
  - `water/network/wasm/flood-kernel.wat`: `2` -> `2 256` (`16 MiB` cap).
  - `water/network/wasm/network-kernel.wat`: `2` -> `2 256` (`16 MiB` cap).
  - `weather/wasm/weather-band-kernel.wat`: `8` -> `8 256` (`16 MiB` cap).
- **Rebuilt binaries & generated `bytes.ts` (`point-bytes.ts`):** Rebuilt all 26 `.wasm` binaries via each directory's `build.ts`/`build.mjs`/`point-build.ts` (`<= 4,096 B` each, max `4,092 B` on `lineage-kernel.wasm`).
- **Base64 `=` padding fix (`packages/worldgen/src/lore/wasm/runtime.ts`):** Rebuilding `glyphs-kernel.wasm` (`2,991 B -> 2,992 B`, `==` padding) exposed a latent decoder bug where `Int16Array(128).fill(-1)` left `B64_LUT[61] === -1`, sign-extending `| -1` across trailing data bytes. Set `B64_LUT[61] = 0`.
- **Regression suite (`packages/worldgen/src/wasm-memory-bounds.test.ts`):** Verifies `0/68` unbounded `.wat` memories, `<= 4,096 B` + `WebAssembly.validate`, `RangeError` on `mem.grow` past `maxPages`, and `==`-padded `glyphs-kernel.wasm` TS parity.

## Measurements (`scanRepoWasmFleet` & `measureBudget`)

- **Fleet scan (`packages/worldgen`, 68 modules):**
  - Unbounded memory modules: **`26 -> 0`**
  - Initial linear memory pages: **`337 -> 335`** (`21.06 MiB -> 20.94 MiB`, `-128 KiB`), upper bounds capped at `64 KiB – 32 MiB` (previously `4 GiB` unbounded on 26 modules).
  - Total raw WASM bytes: `225,733 B` (`119,132 B` gz); `61` zero-import modules; `7` SIMD modules.
- **Hot-kernel audit (`measureBudget`, WASM vs pure TS):**
  - `lore` (`generateCultureGlyphs`): `8.11 us` vs `53.50 us` (**`6.60x`**, factor `1.21`)
  - `tree-of-life` (`generateTreeOfLife` / `assemblage`): `0.0413 ms` vs `0.2039 ms` (**`4.94x`**) / `0.0303 ms` vs `0.1721 ms` (**`5.68x`**)
  - `water/network` (`flood` / `neighboursOf` / `finishLakes`): `2.050 ms` vs `5.477 ms` (**`2.67x`**) / `0.082 ms` vs `0.989 ms` (**`12.11x`**) / `0.340 ms` vs `0.752 ms` (**`2.21x`**)
  - `weather` (`weatherInto` / `weather-band 1024x32`): `286 ns` vs `1151 ns` (**`4.02x`**) / `1.0700 ms` vs `2.6067 ms` (**`2.44x`**)
  - `fauna` (`placeFaunaCell`): `0.0610 ms` vs `0.0790 ms` (**`1.30x`**)
  - All audited kernels show positive WASM speedups (`0` Design 70 reverts warranted).

## Verification

- `packages/worldgen` Node suite (`--project node`): `163/163` files (`+ wasm-memory-bounds.test.ts` `3/3`), `0` failures (`overview/picture.test.ts` pre-existing skipped).
- Off-GPU strict check (`env -u CI TURBO_FORCE=true pnpm check --strict --browser=none`) and browser verification pending below.
