# 2026-12-10 — PR #152 Biome-Atmosphere Bundle Polish (`canyon-shimmer` + `summit-alpenglow`)

- **Tool / Model:** Antigravity (`gemini-4-neon`)
- **Branch:** `antigravity/feat-render-biome-atmosphere-bundle-152-polish`
- **Scope:** Strictly `packages/render/src/canyon-shimmer/{placement.ts,canyon-shimmer.wgsl,pass.ts,pass.test.ts,pass.browser.test.ts}` and `packages/render/src/summit-alpenglow/{placement.ts,summit-alpenglow.wgsl,pass.ts,pass.test.ts,pass.browser.test.ts}` + this log (zero edits to `.wat`/`.wasm` binaries or `packages/core`).

## Summary of Fixes

### 1. `packages/render/src/canyon-shimmer/**` (`?flags=canyon-shimmer`, order `327`)
- **`placement.ts`:** Exported overflow-safe `wrapCanyonShimmerAbsS(pos, circM)` (`TILE_BASE_M` modular fallback finite at `ts0 = 1e305`, `-0 -> 0`) replacing `floorMod(absS(view), circ)`; normalized trimmed lowercase generator IDs in `resolveCanyonShimmerGeneratorId` and `'wrecked'` in `isWreckedRing`; normalized `-0 -> 0` on wrapped `animTimeS` while preserving 100% TS/WASM bit-exact parity.
- **`canyon-shimmer.wgsl`:** Zero-initialized `VOut` and added per-instance ordered-range finite vertex cull on `visFade` and `sh.shimmerParams.x` (`z = 0.0`) + pre-`f16` sanitization (`warmthBias`, `phase`, `riseCycle`); upgraded fragment `visFade`, `env`, `shimmerGain`, `sunHeat`, and `heatTint.rgb` to Metal-3-`-ffast-math`-safe ordered finite bounds; added hue-preserving `clampCanyonShimmerHdr(premulRgb, sh.shimmerParams.y)` (zero self-equality, zero `discard;`/`pow()`/derivatives) replacing channel-wise `min`.
- **`pass.ts`:** Fixed both coalesced and standalone `applySharedColorViewport` calls from 3-arg `(enc, w, h)` to unified 5-arg `(enc, targetW, targetH, ctx.width, ctx.height)`; added generation-guarded `shader-f16 -> f32` compile fallback + async-to-sync pipeline fallback; moved coalescing (`useShared`), `#layout`, and standalone target checks before packing or `writeBuffer` (allowing encoder-less `sharedColorPass` coalescing and guaranteeing `0` writes on missing standalone targets); nested standalone `try/finally` attachment cleanup; added zero-alloc bit-exact `Uint32Array` upload dedup for BOTH `#uniformBuffer` and `#storageBuffer` (`lastUploadedBytes === 0` steady-state / `reducedMotion`, reset cleanly in `init()`/`encode()`/`destroy()`).

### 2. `packages/render/src/summit-alpenglow/**` (`?flags=summit-alpenglow`, order `384`)
- **`placement.ts`:** Exported overflow-safe `wrapSummitAlpenglowAbsS(pos, circM)` (`TILE_BASE_M` modular fallback finite at `ts0 = 1e305`, `-0 -> 0`) replacing `absS(view)`; wrapped `animTimeS` via `floorMod(safeTime, 3600)` (preventing `float32` precision loss at large timestamps); normalized trimmed lowercase `'wrecked'`; widened `isSummitAlpenglowInOneillWindow` ring type with optional `generator`.
- **`summit-alpenglow.wgsl`:** Upgraded vertex cull from `glowScale <= 0.002` + `z = 2.0` to ordered finite range `!(glowScale > 0.002) || !(glowScale <= 1e20)` + `z = 0.0` with zeroed `VOut` and pre-`f16` sanitization; sanitized `animT`, `coralColor.rgb`, and `crimsonColor.rgb`; added Metal-3-`-ffast-math`-safe ordered-comparison `f32` hue-preserving `clampSummitAlpenglowHdr(rawRgb, sa.params.y)` (zero self-equality, zero `discard;`/`pow()`/derivatives) replacing channel-wise `min`.
- **`pass.ts`:** Exported `SUMMIT_ALPENGLOW_SHADER_F16_WGSL`; added generation-guarded `shader-f16 -> f32` compile fallback + async-to-sync pipeline fallback; added zero-alloc bit-exact `Uint32Array` upload dedup for BOTH `#uniformBuffer` and `#storageBuffer` (`lastUploadedBytes === 0` steady-state / `reducedMotion`, reset cleanly in `init()`/`encode()`/`destroy()`).

## Measurements & Verification
- `./node_modules/.bin/biome check packages/render/src/canyon-shimmer/ packages/render/src/summit-alpenglow/`: **12 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/render` Node Vitest (`src/canyon-shimmer/ src/summit-alpenglow/pass.test.ts src/frame/passes.test.ts`): **4/4 files, 21/21 PASS**
  - `canyon-shimmer`: warm `0.0018 ms/frame`, WASM parity `3.12x` warm (`0.75 us` vs `2.35 us`) / `2.52x` cold (`6.01 us` vs `15.13 us`)
  - `summit-alpenglow`: warm `packSummitAlpenglowInto normalised = 0.0242 ms/frame` (budget `0.15 ms`, 10x guard `1.5 ms`)
- Real Apple Metal 3 Chromium WebGPU (`src/canyon-shimmer/pass.browser.test.ts src/summit-alpenglow/pass.browser.test.ts`): **2/2 files, 6/6 PASS (`1.91 s`, `0` GPU validation errors)**
  - `canyon-shimmer`: `1080p high (f16=true, coalesced=true, veils=64, cacheHit=true, probes=0, software=false): normalised = 0.0250 ms/frame`, `0`-px occluder bleed, `lastUploadedBytes === 0` under `reducedMotion`
  - `summit-alpenglow`: `1080p high warm encode: normalised = 0.040 ms, f16=true, summits=48, cacheHit=true, probes=0, software=false`, `0`-px occluder bleed, `lastUploadedBytes === 0` under `reducedMotion`
