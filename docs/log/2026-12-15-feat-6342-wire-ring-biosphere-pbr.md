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

- Stage 1 strict off-GPU check (`CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict --browser=none`) — **PASS** on `b5482b7e4` in `60 s` (`repo checks` `6.0 s`, `7/7` tasks uncached `35.7 s`, `@arcward/render:test:node` `349/349` / `2548/2548`, `@arcward/web:test:node` `457/457` / `2747/2747`, `bundle-budget: passed`, `0` Chromium launched).
- `env -u CI pnpm --filter @arcward/tool-bench test:browser` — **PASS (`17/17` in `16.36 s`)** (`ref-first-light 0.02%`, `ref-from-the-ridge 1.24%`, `ref-high-day 1.53%`, `ref-into-the-ground 1.40%`, `ref-into-the-star 0.17%`, `ref-long-dusk 0.04%`, `ref-under-the-plate 1.41%`).
- Stage 2 strict check (`CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict`, default `maxWorkersCap: 1`) — run on exact final head (`pnpm check passed on <short sha>` receipt posted on PR #6349).
