# Work log — Offline Nano Banana 3 PBR Asset Forge Plan (Wave 39)

- **Date:** 2026-12-13
- **Tool / Model:** Antigravity Planner (`claude-opus-4-6-thinking` / subagent planner)
- **Branch:** `antigravity/plan-nano-banana-pbr-asset-forge` (cut from `origin/main` at `d239a985c`)

## What was done

1. **Audited Arcward's existing offline surface, terrain material, fauna, model, and check pipelines on `origin/main`:**
   - `tools/surfaces/{pack.ts,catalog.ts,bc5.ts,ktx2.ts,png.ts,pack.test.ts}` and `assets/surfaces/{README.md,manifest.json}`: confirmed 13 terrestrial CC0 scans packed as zero-WASM-decoder `BC5 KTX2` (ZLIB) + RGB8 PNG fallbacks (`9.63 MB` / `12.00 MB` at 1K BC5; `37.77 MB` / `40.00 MB` at 2K BC5; `tools/surfaces/pack.ts` capped at `1231` LOC in `tools/check/src/ratchets/god-files-allowlist.json`).
   - `packages/render/src/terrain/materials/{manifest.ts,provinces.ts,library.ts}` and `packages/render/src/terrain/terrain-material.wgsl`: confirmed `SURFACE_COUNT = 13`, `SURFACE_META_SLOTS = 16` (`SURFACE_UNIFORMS_BYTES = 464 B`, `layerStats[16]` with `min(..., 15u)` clamps), `library.ts` capped at `808` LOC, and eager queueing of all 13 surfaces in `startStreaming()`.
   - `tools/models/src/{fauna-import.ts,meshopt.ts}`, `packages/render/src/models/glb-decoder.ts`, `packages/render/src/fauna/{pass.ts,fauna.wgsl,glb-override.ts,meshes.ts}`, `apps/web/src/fauna/fauna-models.ts`, and `tools/check/src/models.ts`: confirmed `tools/check/src/models.ts` strictly forbids embedded glTF `materials`/`textures`/`images`/`samplers`, `assets/models/fauna/` is not yet populated, `fauna-import.ts` is capped at `1214` LOC, `pass.ts` is capped at `956` LOC, and `glb-override.ts` still calls `readModelGlb` rather than `decodeRuntimeGlb` (`EXT_meshopt_compression`).
2. **Authored accepted decision record:**
   - `docs/decisions/2026-12-13-offline-nano-banana-pbr-asset-forge.md` (`Status: accepted`, `Decided by: Paul (2026-12-13)`).
3. **Authored Design 71:**
   - `docs/design/71-offline-nano-banana-pbr-asset-forge.md` (skipped `docs/design/README.md` intentionally to avoid merge conflicts with Wave 38 Design 70).
   - Detailed the deterministic offline conversion pipeline (`tools/surfaces/from-height.ts`: colour-stripping -> toroidal detrending -> wrap-RMSE + rolled 2D FFT seamlessness verification -> 3-octave Scharr OpenGL `+Y` normals -> cavity/slope linear roughness -> `BC5 KTX2` + RGB8 PNG fallback).
   - Specified the 6 ring-native alien terrain surfaces (`builder-alloy-plate`, `xenomoss-lattice`, `columnar-basalt`, `monolith-relief`, `chitin-strata`, `alien-bark-plated`), 5 fauna archetype tintable UV skins (`grazer`, `glider`, `burrower`, `shoaler`, `construct`) paired with Meshopt colour-free GLBs, 4 Wave 40 alien flora frond/leaf cards, Rule 5 `prompt.json` + `SOURCE.md` provenance, and deferred Tier-1 R2 world-skinning.
4. **Authored 3 strictly disjoint Wave 39 task specs and created 3 matching live GitHub issues (`task,enhancement,size-M`):**
   - `#5646` — `docs/tasks/surfaces-nano-banana-pbr-converter.md` (ready immediately)
   - `#5647` — `docs/tasks/surfaces-alien-ring-native-pack.md` (depends on `#5646`)
   - `#5648` — `docs/tasks/models-fauna-nano-banana-skins.md` (depends on `#5646`; builds on merged `#5450`)

## Key findings & design constraints captured

- **Terrain surface budget math:** With 13 terrestrial scans already at `37.77 MB` / `40.00 MB` (2K BC5), adding 6 alien surfaces requires calibrated library ceilings (`16 MB` 1K / `56 MB` 2K) + strict per-surface caps (`<= 850 KB` 1K / `<= 3.20 MB` 2K) paired with **active-province-scoped lazy streaming** (`packages/render/src/terrain/materials/streaming.ts`), reducing actual per-player initial terrain texture transfer by `> 50%` (`9.63 MB -> <= 4.5 MB` @ 1K; `37.77 MB -> <= 16.0 MB` @ 2K).
- **Uniform slot expansion:** Growing from 13 to 19 surfaces exceeds `SURFACE_META_SLOTS = 16`, so Slice 2 cleanly bumps `SURFACE_META_SLOTS` to `32` (`464 B -> 720 B`) and `layerStats[32]` in `terrain-material.wgsl` with zero `@arcward/core` changes.
- **Colour-free GLB & `checkModels()` alignment:** Keeping fauna `.glb` files strictly texture-free (`MODEL_VERTEX_LAYOUT`, compressed via `EXT_meshopt_compression`) and delivering tintable micro-normals + accent-mask/roughness as colour-free `BC5 KTX2` sidecars preserves Arcward's core invariant while letting `tools/check/src/models.ts` validate `assets/models/fauna/manifest.json` cleanly.
- **God-file ratchets:** Documented exact LOC ceilings (`pack.ts: 1231`, `library.ts: 808`, `fauna-import.ts: 1214`, `pass.ts: 956`) in each task spec so all new logic goes into dedicated sibling modules (`<= 600` LOC each).

## Checks

- Verified repo-relative path hygiene (`0` local workstation paths across all authored files) and external IP hygiene (`0` forbidden terms).
- Verified `TURBO_FORCE=true pnpm check --strict --browser=none` passes cleanly on the committed head (exact SHA and timing recorded on the PR).

## Left unfinished / next steps

- Implementation of `#5646`, `#5647`, and `#5648` (ready to claim in Wave 39 once this planning PR lands; `#5646` can be claimed immediately).
- Adding `71-offline-nano-banana-pbr-asset-forge.md` to `docs/design/README.md` in a clean follow-up once Wave 38 Design 70 merges.
- Wave 40 follow-up task spec for alien flora frond/leaf alpha-relief cards (`packages/render/src/trees/`).
