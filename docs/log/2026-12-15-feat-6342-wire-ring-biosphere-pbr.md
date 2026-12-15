# Work Log: Wire Per-Ring FloraGrammar Palettes & RingProvinceMutation PBR Surfaces (#6342)

**Issue:** #6342 (refs #5375, #5673, #5677)
**Author:** `[antigravity render-terrain]`
**Branch:** `antigravity/feat-6342-wire-ring-biosphere-pbr`

## Changes Implemented

1. **Terrain Surface Library & Pass Mutation Forwarding (`packages/render/src/terrain/materials/library.ts`, `packages/render/src/terrain/pass.ts`):**
   - Extended `SurfaceLibraryOptions` (`provinceOptions`) and `SurfaceLibrary.setProvince(styleOrId, opts?: BuildProvinceSurfaceOptions)` to forward continuous `RingProvinceMutation` overrides (including Wave 39 alien packs `13..18`, strata step/tint, roughness/wetness, tile scale, and star-synced far-forest canopies) cleanly with zero `@arcward/worldgen` dependency in `@arcward/render`.
   - Extended `TerrainPass.setSurfaceProvince(styleOrId, opts)` and `TerrainPass.init(...)` so mutations survive initialization and WebGPU device-loss recovery.
2. **Ordered `FloraGrammar` Array Support & No-Op Guard (`packages/render/src/trees/pass.ts`):**
   - Extended `TreesPass.setFloraGrammars` / `#applyFloraGrammars` to accept both keyed maps/records and ordered `readonly FloraGrammarInput[]` arrays (mapping each `'tree'` slot in `this.#species` deterministically without introducing `@arcward/content` dependencies into `@arcward/web`) and skipped redundant impostor atlas resets on unchanged references.
3. **Render-Worker Biosphere Sync (`apps/web/src/integration/ring-biosphere.ts`, `apps/web/src/integration/worldgen-link.ts`):**
   - Added `createRingBiosphereSync()` wired on `onInit`, `onRing`, and `onPasses` inside the render worker (`worldgen-link.ts`, leaving main-thread bare `/` cold boot `+0 B`).
   - Derives and LRU-caches per-ring `TreeOfLife` `FloraGrammar[]` palettes and `deriveRingProvinceMutations(...)` PBR settings for all non-canonical rings (`spec.name !== 'amber-hollow'`) or when `?flags=tree-of-life` is set (`no-tree-of-life` and `no-province-mutations` respected), while resetting canonical `amber-hollow` to terrestrial defaults so all `17/17` reference views remain unchanged.
4. **Tests (`packages/render/src/terrain/materials/materials.test.ts`, `packages/render/src/trees/canopy-archetypes.test.ts`, `apps/web/src/integration/worldgen-link.test.ts`):**
   - Verified `SurfaceLibrary` constructor `provinceOptions` & `setProvince(id, opts)`, `TreesPass.setFloraGrammars([...])`, and `linkWorldgen` ring switches, device recovery re-attachment, canonical `amber-hollow` reset, `?flags=tree-of-life`, and `?flags=no-province-mutations`.

## Verification

- Stage 1 strict off-GPU check (`CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict --browser=none`) — executed on Stage 1 commit (`0` Chromium launched).
- Stage 2 `[chromium-slot]` strict check (`pnpm check --strict` + `env -u CI pnpm --filter @arcward/tool-bench test:browser` `17/17` refs) — pending `[chromium-slot GRANTED]`.
