---
id: surfaces-alien-ring-native-pack
title: "Generate and pack 6 colour-free Nano Banana 3 alien surfaces into assets/surfaces/ and wire province biome mappings"
milestone: M4
wave: 39
package: packages/render
owns:
  - tools/surfaces/alien-catalog.ts
  - assets/surfaces/**
  - packages/render/src/terrain/materials/**
  - packages/render/src/terrain/terrain-material.wgsl
depends_on: [surfaces-nano-banana-pbr-converter]
critical_path: false
size: M
design: [71-offline-nano-banana-pbr-asset-forge.md, 15-province-themes.md, 33-visual-target.md, 34-rendering-pipeline.md]
---

## Goal

Generate, seamless-verify, and pack the initial 6 colour-free Nano Banana 3 ring-native alien surfaces (`builder-alloy-plate`, `xenomoss-lattice`, `columnar-basalt`, `monolith-relief`, `chitin-strata`, `alien-bark-plated`) into `assets/surfaces/` as `BC5 KTX2` (ZLIB) + RGB8 PNG fallbacks with full Rule 5 provenance, expand `packages/render/src/terrain/materials/` from 13 to 19 layers (`SURFACE_META_SLOTS: 16 -> 32`), add active-province-scoped lazy streaming so initial per-player downloads drop to `<= 4.5 MB` (1K) / `<= 16.0 MB` (2K), and wire province biome mappings & WGSL tinting (tracked in `#5647`, decision `docs/decisions/2026-12-13-offline-nano-banana-pbr-asset-forge.md`).

## Consumes

- `tools/surfaces/from-height.ts` & `tools/surfaces/pack.ts` (`#5646` `surfaces-nano-banana-pbr-converter` — `LocalHeightSource`, `convertRgbPlateToSurfacePlanes`, `verifySeamlessness`, per-surface & library byte budgets)
- `docs/design/71-offline-nano-banana-pbr-asset-forge.md` (§3.1 exact art-direction prompts, tile scales, `normalStrength`, `RoughnessProfile`, and province mappings)
- `packages/content` (`provinceStyles`, `materials`, `plantSpecies` for province-driven colour-free WGSL tinting)
- `packages/render/src/terrain/materials/{manifest.ts,provinces.ts,library.ts,weights.ts}` and `packages/render/src/terrain/terrain-material.wgsl`

## Produces

- `tools/surfaces/alien-catalog.ts` (`<= 350` LOC):
  - Exports `ALIEN_SURFACE_CATALOG: readonly SurfaceCatalogEntry[]` defining all 6 `kind: 'local-height'` alien surfaces (`builder-alloy-plate`, `xenomoss-lattice`, `columnar-basalt`, `monolith-relief`, `chitin-strata`, `alien-bark-plated`) with pinned `sourceSha256`, `promptFile`, `normalStrength`, and `roughnessProfile`.
- `assets/surfaces/`:
  - `sources/<id>/prompt.json` and `sources/<id>/SOURCE.md` for all 6 alien surfaces (`AGENTS.md` Rule 5 provenance, zero external IP terms).
  - Packed `1k/bc/<id>.{normal,hr}.ktx2`, `2k/bc/<id>.{normal,hr}.ktx2`, `1k/fallback/<id>.{normal,hr}.png`, `2k/fallback/<id>.{normal,hr}.png`, updated `assets/surfaces/manifest.json` (19 surfaces, `pack.ts --verify` green), and updated `assets/surfaces/README.md` table + measured sizes.
- `packages/render/src/terrain/materials/manifest.ts`:
  - Appends layers `13..18` (`builder-alloy-plate`, `xenomoss-lattice`, `columnar-basalt`, `monolith-relief`, `chitin-strata`, `alien-bark-plated`) to `SURFACE_IDS`, `SURFACE_INDEX`, and `SURFACE_DEFAULTS` (preserving indices `0..12` unchanged).
  - Raises `SURFACE_META_SLOTS` from `16` to `32`.
- `packages/render/src/terrain/materials/provinces.ts` & `packages/render/src/terrain/terrain-material.wgsl`:
  - Raises `SURFACE_UNIFORMS_BYTES` from `29 * 16` (`464 B`) to `45 * 16` (`720 B`) and `layerStats: array<vec4<f32>, 32>` with `min(..., 31u)` clamps across `terrain-material.wgsl`.
  - Maps the 6 alien surfaces into ring provinces (`needle-sea` cliffs -> `columnar-basalt`, `banded-reach` slope aprons -> `chitin-strata`, `stillwater-pans` ancient bedrock -> `monolith-relief`, `redwold` alien carpet / root slopes -> `xenomoss-lattice` / `alien-bark-plated`, foundation exposures `materialId === 5u` & `machine-coast` -> `builder-alloy-plate`), with clean A/B comparison behind `?flags=surfaces` and optional `?flags=no-alien-surfaces` fallback.
- `packages/render/src/terrain/materials/streaming.ts` (`<= 250` LOC, keeping `library.ts <= 808` LOC god-file cap):
  - `activeProvinceSurfaceIds(province: ProvinceSurfaceSet): readonly SurfaceId[]` — returns only the active province's unique layers (typically 4–5 surfaces) plus optional foundation layer so initial download drops below `4.5 MB` (1K BC5) / `16.0 MB` (2K BC5); calling `setProvince()` triggers incremental lazy fetch only for newly needed unresident layers.
- Updated tests in `packages/render/src/terrain/materials/materials.test.ts` and `materials.browser.test.ts`.

## Steps

1. Generate the 6 orthographic seamless `2048x2048` source plates with Nano Banana 3 using the verbatim prompts in `docs/design/71-offline-nano-banana-pbr-asset-forge.md` §3.1; run `tools/surfaces/from-height.ts` to verify seamlessness (`seamRatioH/V <= 1.35`, `crossEnergyRatio <= 1.50`, `|mean(nx,ny)| <= 0.03`) and record `prompt.json` + `SOURCE.md` under `assets/surfaces/sources/<id>/`.
2. Populate `tools/surfaces/alien-catalog.ts`, pack all 19 surfaces via `node tools/surfaces/pack.ts --cache .cache/surfaces --out assets/surfaces`, verify `node tools/surfaces/pack.ts --verify --out assets/surfaces` passes with every new surface `<= 850 KB` (1K BC5) / `<= 3.20 MB` (2K BC5) and `normalPsnr2kDb >= 28 dB`, and update `assets/surfaces/README.md`.
3. Update `packages/render/src/terrain/materials/manifest.ts`, `provinces.ts`, `streaming.ts` (keeping `library.ts <= 808` LOC), and `packages/render/src/terrain/terrain-material.wgsl` (`SURFACE_META_SLOTS = 32`, `SURFACE_UNIFORMS_BYTES = 720`, `layerStats[32]`, province mappings, province-scoped lazy streaming).
4. Update and run `packages/render/src/terrain/materials/materials.test.ts`, `materials.browser.test.ts`, `tools/surfaces/pack.test.ts`, and `TURBO_FORCE=true pnpm check --strict`.
5. Run visual before/after verification on the reference views (Needle Sea, Banded Reach, Redwold, Stillwater Pans, and foundation/monolith close-up) and record real-GPU numbers and byte totals in `docs/log/YYYY-MM-DD-surfaces-alien-ring-native-pack.md`.

## Definition of done

- All 6 alien surfaces pass `tools/surfaces/from-height.ts` seamlessness checks (`seamRatio <= 1.35`, `crossEnergyRatio <= 1.50`), pack cleanly into `assets/surfaces/` (`pack.ts --verify` green, `normalPsnr2kDb >= 28 dB`, each `<= 850 KB` 1K / `<= 3.20 MB` 2K), and carry complete Rule 5 `prompt.json` + `SOURCE.md` provenance.
- `packages/render/src/terrain/materials/` validates all 19 surfaces, streams active-province layers first (`<= 4.5 MB` 1K / `<= 16.0 MB` 2K initial transfer), and tints every alien surface strictly from province palettes with zero baked colour.
- `library.ts` stays `<= 808` LOC; all new `.ts` files stay `<= 600` LOC; zero `@arcward/core` changes; `+0 B` bare `/` cold-boot JS impact.
- All unit, browser, and `pnpm check --strict` tests pass; work runs live on the preview URL under `?flags=surfaces` and is logged in `docs/log/YYYY-MM-DD-surfaces-alien-ring-native-pack.md`.

## Needs a real GPU

- Run `pnpm bench --gpu-check` (Apple Metal 3 / gaming GPU) comparing before vs. after on `ref-first-light` and `ref-high-day` at both laptop (1080p, 1K, 2 layers) and hero (1440p, 2K, 4 layers) tiers: Terrain pass must remain `<= 1.8 ms` laptop / `<= 2.2 ms` hero (`0` extra texture taps per fragment).
- Attach before/after screenshots of Needle Sea (`columnar-basalt`), Banded Reach (`chitin-strata`), Redwold (`xenomoss-lattice` + `alien-bark-plated`), Stillwater Pans (`monolith-relief`), and a Builder foundation exposure (`builder-alloy-plate`) proving zero visible tiling seams at 2 m, 15 m, and 60 m.

## Out of scope

- Building `tools/surfaces/from-height.ts` or modifying `tools/surfaces/pack.ts` / `catalog.ts` (owned by `#5646` `surfaces-nano-banana-pbr-converter`).
- Fauna skins or `assets/models/fauna/` (owned by `#5648` `models-fauna-nano-banana-skins`).
- Alien flora frond/leaf alpha-relief cards (`packages/render/src/trees/`, Wave 40) or Cloudflare R2 upload cutover (`docs/design/68-r2-media-and-sourcemaps.md`).
