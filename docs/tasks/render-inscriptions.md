---
id: render-inscriptions
title: "Procedural GPU builders' glyph-inscription OBB decal pass (?flags=lore-decoder)"
milestone: M4
wave: 17
package: packages/render
owns:
  - packages/render/src/inscriptions/**
depends_on:
  - render-core
  - render-terrain
  - worldgen-lore
critical_path: false
size: M
design:
  - 08-performance-and-observability.md
  - 28-lore-and-discovery.md
  - 34-rendering-pipeline.md
---

## Goal

Render procedural builders' glyph inscriptions on monoliths, ruin friezes, stations, and buried vault thresholds in raw WebGPU behind `?flags=lore-decoder` (`INSCRIPTIONS_FLAG = 'lore-decoder'`). Accepts `worldgen-lore` `BuilderGlyph` / `GlyphStroke` / `SiteInscription` structures zero-copy (and provides a deterministic ring-seed fallback script inside Layer 6 `@arcward/render`), rasterizes a `6x4` (`768x512` `r8unorm`) signed-distance chisel atlas per ring culture, and projects up to `64` multi-glyph bands (`1–4` concepts per decal) in one instanced OBB decal draw call (`order = 255`, strictly before `sceneCopy`), using `textureDimensions(depthTex, 0)` for TAA dynamic-resolution safety and `Float64` `deltaPosS` seam wrapping.

## Consumes

- From `@arcward/core` (existing): `deltaPosS`, `FRAME_UNIFORMS_WGSL`, `FrameContext`, `PASS_ORDER`, `RenderPass`, `RenderPassFactory`, `RingPos`, `RingSpec`.
- From `@arcward/render` internals: `HifiFrameContext`, `SCENE_COLOR_FORMAT`, `DEPTH_RECONSTRUCT_WGSL`, `OCTAHEDRAL_WGSL`, `SKY_LIGHT_WGSL`, `composeWgsl`.
- Structural zero-copy match for `worldgen-lore` (`#1282`, no `@arcward/worldgen` dependency edit): `LORE_CONCEPT_IDS`, `BuilderStyleFamily`, `GlyphStroke`, `BuilderGlyph`, `SiteInscription`.

## Produces

- `packages/render/src/inscriptions/types.ts`: constants, `LoreConceptId`, structural glyph/inscription interfaces, and packed `96 B` instance layout.
- `packages/render/src/inscriptions/atlas.ts`: deterministic `768x512` (`6x4` cells) signed-distance chisel heightfield rasterizer for any `BuilderGlyph` map plus deterministic ring-seed script fallback.
- `packages/render/src/inscriptions/batch.ts`: zero-allocation `Float64` ring-seam wrapping, nearest-K culling, OBB basis orthonormalization, and deterministic test batch helper.
- `packages/render/src/inscriptions/inscriptions.wgsl` + `pass.ts`: auto-discovered `InscriptionPass` behind `flag = 'lore-decoder'`.
- `packages/render/src/inscriptions/inscriptions.test.ts` + `pass.browser.test.ts`: Node unit invariants, `measureBudget` CPU packing benchmark, and headless Chromium WebGPU + GPU timestamp verification.

## Definition of done

- `biome check`, `node tools/check/src/cli.ts`, `@arcward/render typecheck`, Node `inscriptions.test.ts`, Chromium WebGPU `pass.browser.test.ts`, and `@arcward/web build` pass cleanly (`0` raw `performance.now()` in `*.test.ts`).
- Apple Metal 3 `gpu.inscriptions` timestamps stay `<= 0.12 ms` laptop (`1080p`) and `<= 0.25 ms` hero (`1440p`).
- Zero edits to `packages/core`, `pnpm-lock.yaml`, `packages/render/package.json`, `packages/render/src/index.ts`, or `world-markings/**`.
