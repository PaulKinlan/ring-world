# Session log: WASM kernel for `packages/render/src/craft-ghost/trail.ts`

- **Date:** 2026-12-09
- **Tool / Model:** `[antigravity gemini-pro-next]`
- **Branch:** `antigravity/perf-wasm-render-craft-ghost-trail-kernel`
- **Issue:** `Refs #736` (swarm task `#7440`)

## What was done

1. Authored hand-written zero-import WebAssembly text kernel in
   `packages/render/src/craft-ghost/wasm/ghost-kernel.wat` (`ghost-kernel.wasm` = **3,335 bytes**
   `<= 4,096 B`, fixed static 1-page linear memory `65,536 B`, `0` WASM imports, `0` `memory.grow`):
   - Tile-first ring wrap `$delta_pos_s` with bit-exact IEEE-754 `$fmod_pos`, cancellation-free
     inner-cylinder placement (`$sinc_safe` `1e-2` Taylor + 4-stage Cody-Waite `$sincos`),
     overflow/underflow-safe `$hypot3`, course tangent chaining across accepted trail nodes,
     ghost craft silhouette + beacon placement (`kind = 1`), stable back-to-front `f32`
     distance insertion sort, and 280-float uniform buffer serialization via 4x `i64.store`
     item copies.
   - Exports single-call fast path `pack_ghost_single` (`<= 1,024` trail nodes) plus chunked
     streaming entry points `begin_ghost_pack`, `pack_ghost_trail_chunk`, and `finish_ghost_pack`
     for arbitrarily long trails (`> 1,024` candidates).
2. Added `packages/render/src/craft-ghost/wasm/build.ts` (`wat2wasm` compilation,
   `WebAssembly.validate`, `0`-import and `<= 4,096 B` enforcement, `bytes.ts` codegen + `--check`).
3. Added `packages/render/src/craft-ghost/wasm/runtime.ts` with pure-JS `atob`-free `B64_LUT`
   base64 decode, lazy synchronous instantiation, cached static TypedArray views, automatic pure-TS
   fallback when `WebAssembly === undefined` or angles exceed `1e6`, and test disable/reset hooks.
4. Minimally wired `packages/render/src/craft-ghost/trail.ts` (`packGhostInto`), preserving
   `packGhostIntoTs` as pure-TS fallback/oracle and exposing zero-object flat-SoA `packGhostSoAInto`.
5. Added differential parity, fallback, multi-chunk (`1,088` nodes), and `@arcward/perfkit`
   `measureBudget` tests in `packages/render/src/craft-ghost/wasm/wasm.test.ts` (Rule-9
   constant `10x` `normalisedMs` caps, `0` relative speedup assertions, `0` raw `performance.now()`).

## Measurements & Verification

- **WASM binary:** `ghost-kernel.wasm` = `3,335 bytes` (`<= 4,096`), `0` WASM imports, static `1` page (`65,536 bytes`).
- **`node packages/render/src/craft-ghost/wasm/build.ts --check`:** PASS.
- **`pnpm exec biome check packages/render/src/craft-ghost/trail.ts packages/render/src/craft-ghost/wasm/`:** PASS.
- **`pnpm --filter @arcward/render exec tsc --noEmit -p tsconfig.json`:** PASS.
- **`pnpm --filter @arcward/render exec vitest run --project node src/craft-ghost/`:** PASS (`2/2` test files, `7/7` tests passed; bit-exact `Object.is` across all `presets` & `cylinderPresets`, `s = 0` seam wraps, skipped null/out-of-range trail nodes, extreme `> 1e6` angle TS fallback, `-0`, `NaN`/`±Infinity`, and `1,088`-node multi-chunk trails).
- **`@arcward/perfkit` `measureBudget` (`src/craft-ghost/wasm/wasm.test.ts`):**
  - `packGhostInto` (`500 x 33` object array): WASM `0.706ms` (`normalisedMs=0.706ms`) vs TS `1.294ms` (**1.83x speedup**, `< 3ms * 10`).
  - `packGhostSoAInto` (`500 x 33` flat SoA): WASM `0.505ms` (`normalisedMs=0.505ms`) vs TS `1.523ms` (**3.02x speedup**, `< 3ms * 10`).
- **`node tools/check/src/cli.ts`:** PASS (all 15 repo checks).
- **`pnpm --filter @arcward/web run build`:** PASS (`vite build`, `1,511` modules).
