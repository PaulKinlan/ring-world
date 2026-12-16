# Migrating the Final 3 `UNSTRIPPED_WGSL_FILES` to `// @...` Anchors (`#6867`)

- **Task / Issues:** `#6867` (`Refs #5374, #6534`)
- **Date:** 2026-12-16
- **Branch:** `antigravity/strip-final-3-wgsl-6867`

## Summary

Migrated the remaining 3 unstripped shader sources (`terrain/terrain.wgsl`, `groundcover/scatter.wgsl`, `vegetation-look/foliage.wgsl`) to explicit `// @...` comment markers preserved by `wgsl-strip.ts`, emptying `UNSTRIPPED_WGSL_FILES` to `[]`:

1. **`packages/render/src/terrain/terrain.wgsl`, `shader-compose.ts` (`383` LOC), `terrain-clipmap/terrain-shader.ts` (`244` LOC):**
   - Added `// @terrain-tail-begin` immediately before the Option B window cutout block and pointed `TERRAIN_TAIL_ANCHOR` to it (`terrain-clipmap/terrain-shader.ts`).
   - Wrapped the GGX land specular block with `// @terrain-land-spec-begin` / `// @terrain-land-spec-end` and spliced via `replaceMarkerBlock(...)` in `buildTerrainShaderWgsl` (`terrain/shader-compose.ts`).
2. **`packages/render/src/groundcover/scatter.wgsl`, `hiz-cull.ts` (`266` LOC):**
   - Wrapped the barrier clump-compaction block with `// @scatter-compact-begin` / `// @scatter-compact-end` and sliced cleanly in `buildGroundCoverScatterShaderWgsl(..., true)` (`groundcover/hiz-cull.ts`).
3. **`packages/render/src/vegetation-look/foliage.wgsl`, `foliage.ts` (`422` LOC), `preview-shader.ts` (`295` LOC):**
   - Wrapped the translucent foliage lighting block in `shadeFoliage` with `// @shade-foliage-begin` / `// @shade-foliage-end` and sliced cleanly in `buildFoliageWgsl(true)` (`vegetation-look/foliage.ts`).
   - Updated `buildVegetationPreviewWgsl(useF16)` (`vegetation-look/preview-shader.ts`) to compose `buildFoliageWgsl(useF16)` directly instead of `.replace(FOLIAGE_WGSL.trim(), ...)` so no whole-shader string anchor embeds stripped comments.
4. **`apps/web/dev/wgsl-strip.ts` (`100` LOC) & `apps/web/dev/wgsl-strip.test.ts`:**
   - Emptied `UNSTRIPPED_WGSL_FILES = []`.
   - Verified `UNSTRIPPED_WGSL_FILES` is empty, all `// @...` markers survive stripping, and `violationsFor(() => true)` is `[]`.

## Frame-1 Bundle Measurements (`pnpm --filter @arcward/web build`)

Measured off `origin/main@ab3282035` vs. this branch using `node` `fs.readFileSync` + `zlib.gzipSync`:

- **Before (`origin/main@ab3282035`):** `default-passes-DoO4LWvs.js` `668,234 B` raw (`668.23 kB`) | `186,026 B` gzip (`186.03 kB`)
- **After (`antigravity/strip-final-3-wgsl-6867`):** `default-passes-Db61ez-v.js` `653,869 B` raw (`653.87 kB`) | `179,529 B` gzip (`179.53 kB`)
- **Savings:** **`-14,365 B` raw (`-14.37 kB`) / `-6,497 B` gzip (`-6.50 kB`)**

## Verification

- Stage-1 off-GPU checks (`0` Chromium): `wgsl-strip.test.ts`, `@arcward/render:test:node`, `@arcward/web:test:node`, `typecheck`, `biome check`, `build`, `bundle-budget`, `cli.ts`.
- Stage-2 browser checks (queued on `[chromium-slot]`): full `pnpm check` + `env -u CI pnpm --filter @arcward/tool-bench test:browser` (`17/17` metal-3 visual refs).
