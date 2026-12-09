# Session Log: `<= 4,096 B` WAT/WASM 768x512 SDF glyph atlas rasterizer (`render/inscriptions`)

- **Date:** 2026-12-09
- **Tool / model:** `[antigravity gemini-flash-next]`
- **Issue:** Closes `#1840` (`Refs #1347`)
- **Branch:** `antigravity/perf-render-inscriptions-wasm` (from `origin/main@de04db6d`)

## Summary

Accelerated `rasterizeGlyphAtlasInto` (`768x512 = 393,216` SDF texels across 24 `LoreConceptId` glyph cells) with a synchronous, zero-import `1,584 B` WAT/WASM kernel (`<= 4,096 B` main-thread sync cap) and transparent TS fallback, achieving **`10.78x` real Node speedup** (`41.93 ms -> 3.889 ms`) with **`<= 1` LSB byte parity** across all 4 `BUILDER_STYLE_FAMILIES` (`monolith`, `lattice`, `terraced`, `radial`) and edge strokes, with zero edits to `pass.ts`, `batch.ts`, `inscriptions.wgsl`, `packages/core`, `packages/render/src/index.ts`, or `pnpm-lock.yaml`.

## Changes

- [`packages/render/src/inscriptions/wasm/atlas-kernel.wat`](../../packages/render/src/inscriptions/wasm/atlas-kernel.wat) & [`atlas-kernel.wasm`](../../packages/render/src/inscriptions/wasm/atlas-kernel.wasm) (`1,584 B`):
  - Zero-import IEEE-754 `f64` SDF rasterizer across all 24 `128x128` cells in one linear-memory pass (`8` pages = `524,288 B`: `CELL_OFFSET[24]`, `CELL_COUNT[24]`, `STROKES[800]` at `80 B`/stroke, `OUT_ATLAS` at `65536..458751`).
  - Precomputes segment direction/inverse squared length and arc start/span/endpoints in JS once per stroke (eliminating ~400k per-pixel `Math.cos`/`Math.sin` & segment divisions), evaluates `atan2` in `f64` via octant folding + 9-term odd Horner series (`< 3e-9 rad` error), applies tight provably sound AABB/annular rejects (`> 0.067..0.10` UV margin where texel clamps strictly to `0`), and matches JS `Math.round` tie-breaking via `floor(norm + 0.5)`.
- [`packages/render/src/inscriptions/wasm/build.ts`](../../packages/render/src/inscriptions/wasm/build.ts) & [`bytes.ts`](../../packages/render/src/inscriptions/wasm/bytes.ts):
  - Deterministic `wat2wasm` build + `--check` verifier enforcing `<= 4,096 B` and `WebAssembly.validate`.
- [`packages/render/src/inscriptions/wasm.ts`](../../packages/render/src/inscriptions/wasm.ts) & [`atlas.ts`](../../packages/render/src/inscriptions/atlas.ts):
  - Synchronous `new WebAssembly.Module` + cached memory views in `rasterizeGlyphAtlasIntoWasm`, cleanly delegating to `rasterizeGlyphAtlasIntoTs` when WebAssembly is blocked (`workerd` / CSP), test fallback is forced, or strokes exceed `800`.
- [`packages/render/src/inscriptions/wasm.test.ts`](../../packages/render/src/inscriptions/wasm.test.ts):
  - Verifies `1,584 B <= 4,096 B`, zero imports, byte-exact `bytes.ts` match (`Buffer.compare`), `<= 1` LSB parity across all 4 style families + degenerate/wrapping strokes, oversized buffer zero-tail + overflow fallback (`> 800`), and `measureBudget` (`5.09 ms` normalised vs `8 ms` real / `80 ms` 10x CI limit, `0` raw `performance.now()`).

## Verification & Measurements

- Node benchmark (`40` averaged runs across 8 seeds covering all 4 style families, Node.js):
  - TS `rasterizeGlyphAtlasIntoTs`: **`41.930 ms`**
  - WAT/WASM `rasterizeGlyphAtlasInto`: **`3.889 ms`** (**`10.78x` speedup**)
- `node packages/render/src/inscriptions/wasm/build.ts --check`: PASS (`1,584 B <= 4,096 B`)
- `pnpm exec biome check packages/render/src/inscriptions/ docs/log/2026-12-09-render-inscriptions-wasm.md`: PASS (`0` issues)
- `pnpm --filter @arcward/render run typecheck`: PASS
- `pnpm --filter @arcward/render run lint`: PASS (`462` files, `0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node --reporter=dot`: PASS (**`124/124` files, `800/800` tests in `10.15 s`**; `[inscriptions-wasm] 768x512 atlas norm=5.39 ms`, `0` raw `performance.now()`)
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm --filter @arcward/web run build`: PASS (`895 ms`)
