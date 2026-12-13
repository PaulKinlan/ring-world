---
id: models-fauna-nano-banana-skins
title: "Generate tintable UV carapace/plumage skins for the 5 ring-native fauna archetypes, pack Meshopt GLBs, and run visual before/after parity"
milestone: M4
wave: 39
package: tools/models
owns:
  - tools/models/src/fauna-skins.ts
  - tools/models/src/fauna-skins.test.ts
  - tools/models/src/fauna-import.ts
  - tools/models/src/fauna-import.test.ts
  - assets/models/fauna/**
  - packages/render/src/fauna/**
  - apps/web/src/fauna/fauna-models.ts
  - apps/web/src/fauna/fauna-models.test.ts
  - tools/check/src/models.ts
  - tools/check/src/models.test.ts
depends_on: [surfaces-nano-banana-pbr-converter, infra-models-meshopt-compression]
critical_path: false
size: M
design: [71-offline-nano-banana-pbr-asset-forge.md, 12-living-world.md, 33-visual-target.md, 34-rendering-pipeline.md]
---

## Goal

Author colour-free tintable UV micro-detail skins (`BC5 KTX2` OpenGL `+Y` normal + tintable mask/roughness + RGB8 PNG fallbacks) for all 5 ring-native fauna archetypes (`grazer`, `glider`, `burrower`, `shoaler`, `construct`) using Nano Banana 3 and `tools/surfaces/from-height.ts`, pack Meshopt-compressed colour-free fauna `.glb` overrides into `assets/models/fauna/` with full Rule 5 provenance, align `tools/check/src/models.ts` to validate `assets/models/fauna/manifest.json`, wire lazy `@group(3)` derivative-TBN skin shading and `EXT_meshopt_compression` decoding into `packages/render/src/fauna/` and `apps/web/src/fauna/fauna-models.ts`, and verify visual before/after parity and Metal 3 GPU budget (tracked in `#5648`, decision `docs/decisions/2026-12-13-offline-nano-banana-pbr-asset-forge.md`).

## Consumes

- `tools/surfaces/from-height.ts` (`#5646` `surfaces-nano-banana-pbr-converter` — seamless check, OpenGL `+Y` normal & linear roughness extraction) and `tools/surfaces/{bc5.ts,ktx2.ts,png.ts}`
- `tools/models/src/meshopt.ts` (`compressGlbWithMeshopt`, `#5450`, merged on `main`) and `packages/render/src/models/glb-decoder.ts` (`decodeRuntimeGlb`, `#5450`, merged on `main`)
- `tools/models/src/fauna-import.ts` (`buildFaunaGlb`, `importFaunaModelToDir`, `FAUNA_BODY_PLANS`)
- `packages/render/src/fauna/{meshes.ts,pass.ts,fauna.wgsl,glb-override.ts,types.ts}`
- `apps/web/src/fauna/fauna-models.ts` (`loadFaunaModelOverrides`, `attachFaunaModelsBridge`)
- `docs/design/71-offline-nano-banana-pbr-asset-forge.md` (§3.2 exact 5 fauna skin prompts, channel layout, and `<= 2.50 MB` total pack budget)

## Produces

- `tools/models/src/fauna-skins.ts` (`<= 600` LOC, keeping `tools/models/src/fauna-import.ts <= 1214` LOC god-file cap) & `tools/models/src/fauna-skins.test.ts`:
  - `packFaunaSkinPlanes(plan: FaunaBodyPlan, rgbPlate: Uint8Array, size: number, opts)`: converts a Nano Banana 3 fauna relief plate into deterministic `512x512` `BC5 KTX2` (`<plan>.skin.normal.ktx2` `<= 160 KB` + `<plan>.skin.mr.ktx2` `<= 90 KB`, ZLIB, 10 mips) and `256x256` RGB8 PNG fallbacks (`normal.png`, `mr.png`) where `mr.r` is a colour-free tintable accent/cavity mask `[0, 1]` and `mr.g` is linear micro-roughness `[0, 1]`.
  - `buildMeshoptFaunaPack(opts)`: exports canonical 3-LOD colour-free fauna geometry for all 5 archetypes (`grazer`, `glider`, `shoaler`, `burrower`, `construct`), compresses each with `compressGlbWithMeshopt` (verifying `<= 1e-5 m` vertex error and zero embedded glTF `materials`/`textures`/`images`/`samplers`), writes `assets/models/fauna/<plan>/` + `SOURCE.md` + `prompt.json`, and emits `assets/models/fauna/manifest.json` with additive optional `skin` file refs & SHA-256 checksums.
- `assets/models/fauna/`:
  - 5 archetype folders (`grazer/`, `glider/`, `shoaler/`, `burrower/`, `construct/`), each containing `<plan>.<sha8>.glb` (Meshopt-compressed, colour-free), `<plan>.skin.{normal,mr}.ktx2`, `<plan>.skin.{normal,mr}.png`, `SOURCE.md`, and `prompt.json` (Rule 5 provenance), plus `assets/models/fauna/manifest.json` and `assets/models/fauna/README.md` (`<= 2.50 MB` combined total).
- `tools/check/src/models.ts` & `tools/check/src/models.test.ts`:
  - Scopes `checkModels()` so `assets/models/fauna/` is validated cleanly against `assets/models/fauna/manifest.json` (`checkFaunaModels()`): verifies colour-free GLBs (`materials`/`textures`/`images`/`samplers` still strictly forbidden), valid `EXT_meshopt_compression` or standard runtime headers, 3 LODs within `MODEL_LIMITS.prop`, Rule 5 `SOURCE.md` + `prompt.json`, and sidecar skin KTX2/PNG SHA-256 & byte caps — leaving all existing `prop`/`ruin`/`station`/`craft` checks unchanged.
- `packages/render/src/fauna/skins.ts` (`<= 600` LOC, keeping `packages/render/src/fauna/pass.ts <= 956` LOC god-file cap):
  - `createFaunaSkinLibrary(device, opts)` managing two 5-layer `texture_2d_array<f32>` textures (`faunaSkinNormalTex`, `faunaSkinMrTex`) initialized immediately to `1x1` neutral placeholders on frame 0 (`normal=(128,128,255)`, `mr=(0,128,0)`), supporting BC5 KTX2 (`parseKtx2Bc5`) and RGB8 PNG fallback upload with per-plan residency uniform mask.
- `packages/render/src/fauna/glb-override.ts`:
  - Swaps `readModelGlb` to `decodeRuntimeGlb` (`packages/render/src/models/glb-decoder.ts`) so `EXT_meshopt_compression` fauna `.glb` overrides decode transparently within `BUDGETS.modelLoadMs` (`8 ms`).
- `packages/render/src/fauna/fauna.wgsl` & `packages/render/src/fauna/pass.ts`:
  - Binds `@group(3)` fauna skin library in `FaunaPass` (`0` per-frame CPU allocations).
  - Inside `fsFauna` (`!FAUNA_IS_FAR && detailFade > 0.01`): computes WebGPU-uniform-safe skin sampling + screen-space derivative cotangent frame (`dpdx`/`dpdy` on `camRelPos` & `uv`, zero vertex-buffer stride growth beyond `FAUNA_VERTEX_BYTES = 48`), perturbs `N`, blends `albedo` toward `accentRgb` via `skinMr.r`, and modulates `rough` via `skinMr.g`, preserving `MAT_EYE`, `MAT_HORN`, `MAT_EMISSIVE`, `MAT_TRIM`, backlit SSS, and dusk bioluminescence. Statically folded out on `FAUNA_IS_FAR` (`>= 90 m`).
- `apps/web/src/fauna/fauna-models.ts` & `fauna-models.test.ts`:
  - Additive optional `skin` manifest parsing + strict path validation (`resolveSafeFaunaSkinUrl` allowing only relative `.ktx2` / `.png` beneath `/assets/models/fauna/`, rejecting traversal/schemes) + lazy streaming alongside GLB overrides (`+0 B` cold boot on bare `/`).

## Steps

1. Write unit tests first in `tools/models/src/fauna-skins.test.ts`, `tools/check/src/models.test.ts`, `packages/render/src/fauna/glb-override.test.ts`, and `apps/web/src/fauna/fauna-models.test.ts` covering:
   - Deterministic colour-free BC5 skin packing, byte budgets (`<= 160 KB` normal / `<= 90 KB` mr per plan, `<= 2.50 MB` total pack), and Meshopt round-trip decode (`<= 8 ms`, asserted at `10x` per Rule 9).
   - `checkModels()` / `checkFaunaModels()` rejecting embedded glTF `materials`/`textures`/`images`, missing `SOURCE.md`/`prompt.json`, or corrupted skin SHA-256 digests while passing valid `assets/models/fauna/`.
   - `resolveSafeFaunaSkinUrl` rejecting traversal (`..`), absolute paths, query strings, and non-`.ktx2`/`.png` files; graceful silent fallback when skins are missing (`404` -> procedural `fauna.wgsl` shading stays active).
2. Generate the 5 Nano Banana 3 seamless `1024x1024` fauna UV relief plates using the exact prompts in `docs/design/71-offline-nano-banana-pbr-asset-forge.md` §3.2; run `tools/models/src/fauna-skins.ts` to emit all 5 Meshopt GLBs, BC5 KTX2 + PNG skin pairs, `SOURCE.md`, `prompt.json`, and `assets/models/fauna/manifest.json`.
3. Update `tools/check/src/models.ts` (`checkFaunaModels`) and verify `pnpm models check` passes cleanly.
4. Implement `packages/render/src/fauna/skins.ts` (`<= 600` LOC), wire `decodeRuntimeGlb` in `glb-override.ts`, bind `@group(3)` in `pass.ts` (staying `<= 956` LOC) + derivative-TBN sampling in `fauna.wgsl` (verifying `FAUNA_IS_FAR` folds skin taps out), and extend `apps/web/src/fauna/fauna-models.ts`.
5. Run `pnpm --filter @arcward/tool-models test`, `pnpm --filter @arcward/render test:node`, `pnpm --filter @arcward/web test:node`, `pnpm --filter @arcward/render test:browser` (fauna pass tests), and `TURBO_FORCE=true pnpm check --strict`.
6. Capture before/after visual parity screenshots in `packages/render/workbench/fauna.html` across all 5 archetypes (daylight + dusk bioluminescence + 2 contrasting species palettes per archetype proving colour-free tintability) and record numbers in `docs/log/YYYY-MM-DD-models-fauna-nano-banana-skins.md`.

## Definition of done

- All 5 fauna archetypes (`grazer`, `glider`, `burrower`, `shoaler`, `construct`) ship Meshopt-compressed colour-free `.glb` overrides + tintable `BC5 KTX2` / RGB8 PNG UV skins under `assets/models/fauna/` (`<= 2.50 MB` combined total) with complete Rule 5 `SOURCE.md` + `prompt.json` provenance.
- `tools/check` validates both `assets/models/` and `assets/models/fauna/` cleanly; zero `.glb` files contain embedded `materials`/`textures`/`images`/`samplers`.
- `FaunaPass` initializes with `1x1` neutral skin placeholders on frame 0 (`+0 B` bare `/` cold boot, `0` per-frame allocations), decodes Meshopt GLBs in `<= 8 ms`, preserves `FAUNA_IS_FAR` zero-tap LOD2 specialization, and renders crisp fur, plumage, wet scales, metallic chitin, and brushed Builder alloy remixed per species palette.
- `fauna-import.ts <= 1214` LOC, `pass.ts <= 956` LOC, all new non-test `.ts` files `<= 600` LOC, zero `@arcward/core` edits, zero new npm dependencies, and `pnpm check --strict` green.

## Needs a real GPU

- Run `pnpm bench --gpu-check` (Apple Metal 3) measuring `FaunaPass` GPU time before vs. after with 50 visible mixed-archetype creatures at LOD0/LOD1 (`+ <= 0.15 ms` delta) and LOD2 `>= 90 m` (`0.00 ms` delta).
- Attach before/after screenshots from `packages/render/workbench/fauna.html` and live preview (`?flags=fauna`) showing all 5 archetypes under golden-hour grazing sunlight and dusk bioluminescence across at least two distinct ring species palettes per archetype.

## Out of scope

- Terrain surface packing or `packages/render/src/terrain/` changes (owned by `#5646` and `#5647`).
- Alien flora frond/leaf alpha-relief cards (`packages/render/src/trees/`, deferred to Wave 40).
- Re-compressing existing non-fauna prop/ruin/station/craft GLBs under `assets/models/{prop,ruin,station,craft}/`.
