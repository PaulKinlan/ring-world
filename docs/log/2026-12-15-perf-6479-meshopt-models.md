# 2026-12-15: Lossless EXT_meshopt_compression for runtime `.glb` models (#6479)

- **Issue:** #6479 (Refs #5374, #5450)
- **Branch:** `antigravity/perf-6479-meshopt-models`

## Problem
1. `packages/render/src/models/glb-decoder.ts` (`decodeRuntimeGlb`) and `tools/models/src/meshopt.ts` (`compressGlbWithMeshopt`) were implemented under `#5450` and already enabled for `assets/models/fauna/*.glb` and `avatars/explorer-suit.ts`.
2. However, the `151` runtime `.glb` models in `assets/models/{station,ruin,craft,prop,explorer}/**` remained uncompressed (`49.36 MiB`), `ModelStore` (`packages/render/src/models/store.ts`) and `packages/render/workbench/models.ts` still called `readModelGlbWithLayout` / `readModelGlb` directly rather than `decodeRuntimeGlb`, and `tools/models/src/glb/glb.ts` (`decodeModelGlb` / `pnpm models check`) rejected `EXT_meshopt_compression`.

## Changes (in progress)
- Wire `ModelStore` and model workbench through `decodeRuntimeGlb`, with unit tests covering `EXT_meshopt_compression` payloads.
- Support `EXT_meshopt_compression` inflation in `tools/models` (`decodeModelGlb`, `pnpm models check`) and add an already-compressed guard in `compressGlbWithMeshopt`.
- Compress the `151` uncompressed runtime `.glb` models under `assets/models/{station,ruin,craft,prop,explorer}/**`, regenerate hashed filenames / `SOURCE.md` `File:` fields / `assets/models/manifest.json`, and verify `0.00e+0 m` lossless vertex error + full `decodeModelGlb` and `decodeRuntimeGlb` round-trip parity.
- Update tests that assumed uncompressed/hardcoded-hash repo `.glb` files to resolve paths from `assets/models/manifest.json`.
