# 2026-12-08 — Task spec: `world-markings` (#172)

- **Tool / Model:** `antigravity gemini-4-neon`
- **Issue:** #172 (`Idea: World Markings & 'Cave Paintings' — Discoverable Surface Pigments & Environmental Art`)
- **Branch:** `antigravity/docs-172-world-markings`
- **PR:** Docs-only task spec PR (`Refs #172`, held without auto-merge for `claude planning` / Paul review)

## What I did

1. Verified `#172` was open and unclaimed, assigned it, and posted a claim comment.
2. Read the grounding design documents (`docs/design/16-caves-and-underground.md`, `22-multiplayer.md`, `28-lore-and-discovery.md`, `34-rendering-pipeline.md`), task spec conventions (`docs/tasks/README.md`, `audio-soundscape.md`, `sim-signal-cairns.md`), and live codebase symbols across:
   - `@arcward/core` (`PASS_ORDER`, `FRAME_UNIFORMS_WGSL`, `RenderPass`, `FrameContext`, `RingPos`, `RingSpec`, `RingKey`, `deltaPosS`)
   - `@arcward/worldgen` (`raycastGround`, `raycastVolume`, `sampleVolumeInto`, `baseDensityAt`, `heightAt`, `featuresNear`)
   - `@arcward/sim` (`digRaycastView`, `getActiveDigVolume`, `ringKeyForSpec`, `FeatureSource`, `sharedRingContext`, `viewDirection`)
   - `@arcward/render` (`discoverPasses`, `HifiFrameContext`, `ColorPassCoalescer`, `OCTAHEDRAL_WGSL`, `CYLINDER_MATH_WGSL`, `lightSampleAtVec4`)
   - `@arcward/ui` (`discoverPanels`, `scrim.ts`) and `apps/web` (`app.ts`, `flags.ts`, `workers/render.ts`, `atlas-store/store.ts`, `detmath-seed.ts`)
3. Audited all existing keyboard shortcuts across `packages/ui/src/` and `apps/web/src/` and selected `KeyX` (100% collision-free) for the Stamp & Stencil Kit modal.
4. Authored `docs/tasks/world-markings.md` (Wave 13, `milestone: M2`, `size: M`, 3-PR split across `packages/sim`, `packages/render`, and `packages/ui` + `apps/web`) featuring:
   - **Zero-moderation v1 Stamp & Stencil Kit** (16 closed motifs: 8 explorer marks + 8 builders' script glyphs; 6 natural mineral pigments including low-light bioluminescent `spore-ink`), strictly honoring `22-multiplayer.md` MP2.
   - **Multiplayer-ready deterministic op log** (`WorldMarkingOp` with `seq`, `author: 'local'`, `simTimeS`, zero `Date.now()` in sim), `25 m` protected-landmark exclusions, `32`-per-2 km-cell density caps, and sheltered (`0.1×`) vs exposed weathering.
   - **Projected WebGPU OBB decal pass (`WorldMarkingsPass` at order `245`, `PASS_ORDER.groundcover + 5`)** reading `ctx.depthView` + optional `ctx.targets?.views.normalRoughness` in a colour-only HDR pass with zero `depthStencilAttachment` hazard, deterministic `512×512` `r8unorm` procedural stamp atlas (`256 KB` VRAM, zero external image downloads), `0.000 ms` fast skip when empty, `<= 0.15 ms` Metal 3 GPU budget for 64 active decals, and full `Needs a real GPU` checklist.
   - **Zero `@arcward/core` / `mount.ts` / `types.ts` / `renderer.ts` / `worker.ts` churn** using a dedicated flag-scoped `MessagePort` bridge in `apps/web/src/workers/render.ts`, dormant auto-discovered UI panel, and private per-`RingKey` OPFS/IndexedDB persistence.

## Checks run

- `node tools/check/src/cli.ts`
- `pnpm tasks`
