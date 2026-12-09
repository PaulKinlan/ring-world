# Session log: WASM kernel for `packages/render/src/horizon-skirt/geometry.ts`

- **Date:** 2026-12-09
- **Tool / Model:** `[antigravity gemini-pro-next]`
- **Branch:** `antigravity/perf-wasm-render-horizon-skirt-kernel`
- **Issue:** `Refs #736` (swarm task `#7310`)

## What was done

1. Authored hand-written zero-import WebAssembly text kernel in
   `packages/render/src/horizon-skirt/wasm/skirt-kernel.wat` (`skirt-kernel.wasm` = **2,500 bytes**
   `<= 4,096 B`, fixed static 2-page linear memory `131,072 B`, `0` WASM imports, `0` `memory.grow`):
   - `compute_skirt_range` / `compute_skirt_range_batch`: bounded inner/outer radial span and
     `<= 1 ULP` IEEE-754 `$ln_pos` (`i64.reinterpret_f64` exponent extraction + degree-19
     `atanh` minimax series) with exact `Math.fround` parity.
   - `pack_skirt_uniforms` / `pack_skirt_uniforms_batch`: full float64 `ringFraction` seam wrap
     (including bit-exact IEEE-754 binary remainder `$fmod_pos` on extreme `ts0 * TILE_BASE_M`
     overflow), float64 rim subtraction (`+-halfW - camU`), finite/nullish/non-positive guards,
     and 20-lane `f32` uniform packing.
   - `build_skirt_indices`: emits 16-column tiled `uint16` triangle indices (`30,720` indices) via
     aligned `i32.store` little-endian `u16` pairs directly into page 1 (`65536..126975`).
2. Added `packages/render/src/horizon-skirt/wasm/build.ts` (`wat2wasm` compilation,
   `WebAssembly.validate`, `0`-import and `<= 4,096 B` enforcement, `bytes.ts` codegen + `--check`).
3. Added `packages/render/src/horizon-skirt/wasm/runtime.ts` with pure-JS `atob`-free `B64_LUT`
   base64 decode, lazy synchronous instantiation, cached fixed TypedArray views, automatic pure-TS
   fallback when `WebAssembly === undefined` or instantiation fails, and test disable/reset hooks.
4. Minimally wired `packages/render/src/horizon-skirt/geometry.ts` (`computeSkirtRange`,
   `packSkirtUniforms`, `buildSkirtIndices`) while preserving pure-TS `*Ts` references and exposing
   zero-alloc `buildSkirtIndicesInto`, `computeSkirtRangeBatch`, and `packSkirtUniformsBatch`.
5. Added differential parity, fallback, and `@arcward/perfkit` `measureBudget` tests in
   `packages/render/src/horizon-skirt/wasm/wasm.test.ts` (Rule-9 constant `10x` `normalisedMs`
   caps, `0` relative speedup assertions, `0` raw `performance.now()`).

## Measurements & Verification

- **WASM binary:** `skirt-kernel.wasm` = `2,500 bytes` (`<= 4,096`), `0` WASM imports, static `2` pages (`131,072 bytes`).
- **`node packages/render/src/horizon-skirt/wasm/build.ts --check`:** PASS.
- **`pnpm exec biome check packages/render/src/horizon-skirt/geometry.ts packages/render/src/horizon-skirt/wasm/`:** PASS.
- **`pnpm --filter @arcward/render exec tsc --noEmit -p tsconfig.json`:** PASS.
- **`pnpm --filter @arcward/render exec vitest run --project node src/horizon-skirt/`:** PASS (`3/3` test files, `19/19` tests passed; bit-exact `Object.is` across all `presets` & `cylinderPresets`, seam wraps, `1e307` overflow, `-0`, `NaN`/`±Infinity`, multi-chunk batches, and `30,720` indices).
- **`@arcward/perfkit` `measureBudget` (`src/horizon-skirt/wasm/wasm.test.ts`):**
  - `buildSkirtIndicesInto` (`20 x 30,720` indices): WASM `0.065ms` (`normalisedMs=0.065ms`) vs TS `0.159ms` (**2.44x speedup**, `< 2ms * 10`).
  - `packSkirtUniformsBatch` (`16 x 256` frames): WASM `0.093ms` (`normalisedMs=0.093ms`) vs TS `0.806ms` (**8.67x speedup**, `< 2ms * 10`).
- **`node tools/check/src/cli.ts`:** PASS (all 15 repo checks).
- **`pnpm --filter @arcward/web run build`:** PASS (`vite build`, `1,471` modules).
