# 2026-12-15: Lossless EXT_meshopt_compression for runtime `.glb` models (#6479)

- **Issue:** #6479 (Refs #5374, #5450)
- **Branch:** `antigravity/perf-6479-meshopt-models`

## Problem
1. `packages/render/src/models/glb-decoder.ts` (`decodeRuntimeGlb`) and `tools/models/src/meshopt.ts` (`compressGlbWithMeshopt`) were implemented under `#5450` and already enabled for `assets/models/fauna/*.glb` and `avatars/explorer-suit.ts`.
2. However, the `151` runtime `.glb` models in `assets/models/{station,ruin,craft,prop,explorer}/**` remained uncompressed on disk (`49.36 MiB`), `ModelStore` (`packages/render/src/models/store.ts`) and `packages/render/workbench/models.ts` still called `readModelGlbWithLayout` / `readModelGlb` directly rather than `decodeRuntimeGlb`, and `tools/models/src/glb/glb.ts` (`decodeModelGlb` / `pnpm models check`) rejected `EXT_meshopt_compression`.

## Changes
- Wired `packages/render/src/models/store.ts` (`createModelStore`) and `packages/render/workbench/models.ts` to decode runtime `.glb` buffers through `decodeRuntimeGlb`, and added a `ModelStore` unit test covering `EXT_meshopt_compression` `.glb` assets (`packages/render/src/models/store.test.ts`).
- Added deterministic `EXT_meshopt_compression` inflation (`tools/models/src/meshopt-decode.ts`) wired into `tools/models/src/glb/glb.ts` (`decodeModelGlb`) so `pnpm models check` (`checkModelsDir`) validates compressed `.glb` payloads, plus an already-compressed guard and index round-trip check inside `compressGlbWithMeshopt` (`tools/models/src/meshopt.ts`).
- Updated `tools/models/src/recipes/explorer-suit.ts` (`publishExplorerSuitAssets`) and its test (`explorer-suit.test.ts`) to publish `suit.meshoptGlb` cleanly.
- Losslessly compressed all `151` uncompressed `.glb` models across `assets/models/{station,ruin,craft,prop,explorer}/**`, updated content-hashed filenames, `SOURCE.md` `File:` fields, `assets/models/explorer/README.md`, and regenerated `assets/models/manifest.json` via `checkModelsDir(..., { write: true })`.
- Updated `tools/models/src/meshopt.test.ts`, `packages/render/src/models/glb-decoder.test.ts`, `packages/render/src/models/glb-wasm.test.ts`, and `tools/bench/src/models.test.ts` to resolve current paths from `assets/models/manifest.json` and assert full `decodeRuntimeGlb` / `decodeModelGlb` coverage across all `151` manifest `.glb` entries.

## Measured Size & Parity Results (`151` compressed + `5` fauna = `156/156` `.glb`s)
All `151` compressed `.glb` files matched their pre-compression `decodeModelGlb` and `decodeRuntimeGlb` outputs (`positions`, `normalsOct`, `uvs`, `masks`, `indices`) identically with `0.00e+0 m` (`0`) max vertex position error.

| Category | Models | Before Raw (B) | After Raw (B) | Raw Saved | Before Gzip (B) | After Gzip (B) | Gzip Saved |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `craft` | 10 | 2,317,560 | 829,476 | -64.21% | 863,208 | 501,758 | -41.87% |
| `explorer` | 1 | 68,528 | 50,444 | -26.39% | 50,399 | 44,587 | -11.53% |
| `prop` | 6 | 999,024 | 244,128 | -75.56% | 241,646 | 166,583 | -31.06% |
| `ruin` | 56 | 16,248,744 | 5,376,660 | -66.91% | 4,368,012 | 3,653,909 | -16.35% |
| `station` | 78 | 32,128,212 | 9,241,800 | -71.23% | 8,751,125 | 6,017,096 | -31.24% |
| **Total (151 models)** | **151** | **51,762,068** | **15,742,508** | **-36,019,560 B (-69.59% / -34.35 MiB)** | **14,274,390** | **10,383,933** | **-3,890,457 B (-27.25% / -3.71 MiB)** |
