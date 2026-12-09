# 2026-12-09 — Perf #1910: Synchronous `<= 4,096 B` WAT/WASM terrain tile texture baker (`packages/render/src/terrain/cache.ts`)

- **Tool / Model:** `[antigravity gemini-flash-next]` (swarm worker `render-terrain`)
- **Issue:** `#1910`
- **PR:** `#1912`
- **Branch:** `antigravity/perf-render-terrain-cache-wasm` (from `origin/main@4c03f7d0`)

## Summary

Implemented a `4,058 B` (`<= 4,096 B`), zero-import synchronous `WebAssembly.Module` tile-baking kernel (`packages/render/src/terrain/cache-wasm/cache-kernel.wat`) with embedded base64 module (`packages/render/src/terrain/cache-wasm/bytes.ts`), reproducible build/verify tool (`packages/render/src/terrain/cache-wasm/build.ts`), `workerd`-safe TS bridge (`packages/render/src/terrain/cache-wasm.ts`), exhaustive parity & Rule-9 budget tests (`packages/render/src/terrain/cache-wasm.test.ts`), and drop-in acceleration inside `bakeTerrainLayer` (`packages/render/src/terrain/cache.ts`).

### Architecture & Disjoint Ownership
- **`packages/render/src/terrain/cache-wasm/cache-kernel.wat` (`4,058 B` compiled `.wasm`, 5 static 64 KiB pages, `0` external host imports):**
  - Exports `mem` and `bakeTerrainLayer(waterId, invTwoStep, waterLevelM, sentinelM, coastalFallbackId, minH, preserveSeabed)`.
  - Performs material classification (`hasWater`, `hasLand`, `hasMixedDry`), seabed height clamping (`preserveSeabed = false/true`), finite-clamped `rg16float` central-difference slope packing (`$clampAndHalf` bit-identical to software `floatToHalf`), tight transition-bbox detection + 4-pass separable `[0.25, 0.5, 0.25]` linear dry feathering (`$blendMixedDry`), 5-wave stamp-deduplicated BFS coastal dilation (`$tryFillCoastalTexel` / `$collectNextFrontier`), boundary corner/edge fallback, and `SRGB_SQRT_LUT` + alpha byte packing (`OUT_MAT`).
  - Returns bitmask flags so `uniform_ocean` (`bit 1`) and `uniform_dry` (`bit 0 | bit 2`) use zero-copy height pass-through and native `TypedArray.fill()` without copying uniform output buffers back out of linear memory.
- **`packages/render/src/terrain/cache-wasm.ts`:**
  - Zero `node:*` imports (`atob` decode + `try/catch` synchronous `new WebAssembly.Module` + `WebAssembly.Instance`), initializing the 8,193-byte `SRGB_SQRT_LUT` in WASM linear memory once per runtime instance.
  - Exposes `getTerrainCacheWasmBytes()`, `getTerrainCacheWasmModule()`, `setForceTerrainCacheTsFallback()`, `isTerrainCacheWasmActive()`, and `bakeTerrainLayerWasm()`.
- **Disjointness:** Zero edits to `packages/render/src/terrain/pass.ts`, `packages/render/src/terrain/select.ts`, `packages/render/src/terrain/wasm/`, `packages/core`, or `pnpm-lock.yaml`.

## Node Benchmarks (Warmed `300` iters via Vite SSR Node runner, WASM vs `setForceTerrainCacheTsFallback(true)`)

| Tile archetype | Iterations | WASM (`us`) | TS fallback (`us`) | Speedup | Max parity delta |
| --- | ---: | ---: | ---: | ---: | --- |
| `uniform_ocean` | 2,000 | `2.43` | `4.34` | **`1.79x`** | `hDiff=0`, `slopeBitsDiffs=0`, `matByteDiff=0` |
| `uniform_dry` | 2,000 | `27.05` | `173.11` | **`6.40x`** | `hDiff=0`, `slopeBitsDiffs=0`, `matByteDiff=0` |
| `mixed_dry` | 1,500 | `123.74` | `268.19` | **`2.17x`** | `hDiff=0`, `slopeBitsDiffs=0`, `matByteDiff=0` |
| `coastal_mixed` | 1,500 | `101.18` | `332.14` | **`3.28x`** | `hDiff=0`, `slopeBitsDiffs=0`, `matByteDiff=0` |
| `coastal_bed` (`preserveSeabed=true`) | 1,500 | `107.25` | `443.66` | **`4.14x`** | `hDiff=0`, `slopeBitsDiffs=0`, `matByteDiff=0` |

In `src/terrain/cache.test.ts` (`measureBudget`), `mixed coastal tile bake` measured `best=0.135 ms` (`0.135 ms` normalised, `<= 1.0 ms` real budget vs pre-WASM baseline `0.320 ms`).

## Verification

- `node packages/render/src/terrain/cache-wasm/build.ts --check` -> `cache-kernel.wasm: 4058 bytes (<= 4096)` PASS
- `pnpm --filter @arcward/render lint` -> `Checked 466 files in 189ms. No fixes applied.`
- `pnpm --filter @arcward/render exec vitest --project node run` -> **`125 passed (125)`, `810 passed (810)`** in `5.76s` (`cache.test.ts` `16/16`, `cache-wasm.test.ts` `4/4`)
- `pnpm exec turbo run typecheck lint --affected` -> `Tasks: 4 successful, 4 total` (`@arcward/render`, `@arcward/web`)
- `node tools/check/src/cli.ts` -> `repo checks passed: layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`
- `pnpm --filter @arcward/web build` -> `✓ built in 2.47s` PASS
