# Session log — Terrain Synthetic Analytic Height & Tile WAT/WASM Kernel

- **Tool / Model:** `[antigravity hydrogen-l-tf-high]` (`light`)
- **Date:** 2026-12-09
- **Refs:** `#736`
- **Branch:** `antigravity/perf-render-terrain-synthetic-wasm`

## What Was Audited

1. Checked `#5564` candidates against `origin/main` and active worktrees/PRs:
   - `packages/light/src/` (`squares.ts`, `orbital.ts`, `artificial/`) already route through `packages/light/src/wasm/light-kernel.wat`.
   - `packages/render/src/world-markings/` and `packages/render/src/inscriptions/` already have `wasm/atlas-kernel.wat` kernels.
   - `packages/render/src/caves-lighting/types.ts` packs a small fixed-cap uniform block (`MAX_CAVE_SHAFTS`).
   - `packages/render/src/terrain/mesh.ts` already takes `0.0358 ms` (`buildTerrainGridMesh(64)`) and `0.0097 ms` (`buildTerrainCoarseIndices(64, 2)`).
   - `packages/render/src/terrain/synthetic.ts` (`generateSyntheticTile` & `syntheticHeightRaw`) runs `67 x 67 = 4,489` samples of `domain warp + 13 rotated trig waves` (`~67,335` trig/sqrt evaluations) plus `65 x 65 = 4,225` finite-difference material classifications per tile, with `0` open PRs touching it.

## What Was Changed

- `packages/render/src/terrain/synthetic-wasm/synthetic-kernel.wat`:
  - **`2,221 B`** (`<= 4,096 B`) zero-import hand-written WAT module on 1 single 64 KiB linear memory page (`mem`), embedding the 13 `WAVES` constants in static `(data ...)` (`64..583`), scratch `effAmp` (`608..711`), `67x67` `f32` heights (`1024..18979`), `65x65` `u8` material IDs (`19008..23232`), and `[minH, maxH]` (`0..15`).
  - Branchless turn-folding `$sinTurns` with degree-15 Horner polynomial (`< 1e-11` max error vs `Math.sin`), row-invariant `$evalRimTerm`, per-tile `$prepWaves`, float64 `floorMod(..., 4096)` for great-ring `ts0 ~ 1.5e10` wrap invariance, and exported `evalHeightRaw` + `generateTile`.
- `packages/render/src/terrain/synthetic-wasm/build.ts` & `bytes.ts`:
  - Compiles `.wat` -> `.wasm` with `<= 4,096 B` cap + `WebAssembly.validate`, emits `bytes.ts`, and supports `--check`.
- `packages/render/src/terrain/synthetic-wasm/index.ts`:
  - Pure-JS `B64_LUT` decoder (zero `atob`), lazy synchronous `WebAssembly.Module`/`Instance` cache, `typeof WebAssembly !== 'object'` + CSP `Module`-throw TS fallback, zero-allocation typed-array views.
- `packages/render/src/terrain/synthetic.ts`:
  - Exports `syntheticHeightRawTs`, `syntheticHeightAtTs`, `generateSyntheticTileTs` reference fallbacks and routes `syntheticHeightRaw`, `syntheticHeightAt`, and `generateSyntheticTile` through WASM when available.
- `packages/render/src/terrain/synthetic-wasm.test.ts`:
  - Verifies `<= 4,096 B`, zero imports, byte-exact `.wasm === bytes.ts`, conditional `build.ts --check`, `atob = undefined`, `WebAssembly = undefined`, CSP `Module`-throw fallback, parity across levels `[0, 3, 7, 12]`, rim spill, `ts0 = 1.5e10`, non-finite edge cases, and constant Rule-9 `10x` `measureBudget`.

## Benchmarks (Node, `origin/main` + `synthetic-kernel.wasm`)

| Workload | TS Reference | WASM Kernel | Speedup |
| --- | --- | --- | --- |
| `generateSyntheticTile` level 0 | `0.7834 ms` | `0.3489 ms` | **`2.25x`** |
| `generateSyntheticTile` level 3 | `0.9861 ms` | `0.3483 ms` | **`2.83x`** |
| `generateSyntheticTile` level 7 | `0.8426 ms` | `0.2720 ms` | **`3.10x`** |
| `generateSyntheticTile` level 12 | `0.6103 ms` | `0.1716 ms` | **`3.56x`** |
| `syntheticHeightAt` x 20,000 scalar calls | `3.504 ms` | `2.486 ms` | **`1.41x`** |

- Rule-9 `measureBudget` (`synthetic-wasm.test.ts`): level-0 `67x67` tile `norm=0.362 ms` (ceiling `< 6.0 ms` = 10x real `0.60 ms` budget).

## Verification

- `node packages/render/src/terrain/synthetic-wasm/build.ts --check`
- `pnpm exec biome check packages/render/src/terrain/synthetic.ts packages/render/src/terrain/synthetic-wasm packages/render/src/terrain/synthetic-wasm.test.ts`
- `pnpm --filter @arcward/render exec tsc --noEmit`
- `node tools/check/src/cli.ts`
- `pnpm --filter @arcward/render exec vitest run --project node`
- `pnpm exec turbo run typecheck lint --affected`
- `pnpm --filter @arcward/web run build`
