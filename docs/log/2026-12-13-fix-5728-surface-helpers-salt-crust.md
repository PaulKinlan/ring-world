# Fix `surface-helpers.wgsl` `sandOverride` `salt-crust` Index (`Closes #5728`)

- **Agent:** `[antigravity gemini-flash-next]`
- **Date:** 2026-12-13
- **Issue:** `#5728`
- **Branch:** `antigravity/fix-5728-surface-helpers-salt-crust` (off `origin/main` @ `011d4b8da`)

## Root Cause & Fix

- `packages/render/src/terrain/surface-helpers.wgsl:88` checked `surfaceMat.layerIds.x != 9u` (`bark-smooth`, `SURFACE_INDEX['bark-smooth'] === 9`) instead of `11u` (`salt-crust`, `SURFACE_INDEX['salt-crust'] === 11`), causing `stillwater-pans` (`layers[0] === 'salt-crust'`) to receive the flat `sandOverride` treatment in far terrain shading (`evaluateTerrainSurfaceFar`).
- Updated `packages/render/src/terrain/surface-helpers.wgsl:88` to check `surfaceMat.layerIds.x != 11u`.
- Added regression coverage in `packages/render/src/terrain/pass-lifecycle.test.ts` verifying both `TERRAIN_SHADER_WGSL` and `TERRAIN_SHADER_F16_WGSL` emit `surfaceMat.layerIds.x != ${SURFACE_INDEX.sand}u && surfaceMat.layerIds.x != ${SURFACE_INDEX['salt-crust']}u` (and not `bark-smooth` `9u`) in `evaluateTerrainSurfaceFar`.
- Also filed unassigned `found` issue `#5732` for the matching `layerIds.x != 9u` check in `packages/render/src/terrain-clipmap/terrain-clipmap-fs.wgsl` (`L83`, `L336`, outside `#5728` scope).

## Verification

- Verified `packages/render/src/terrain/pass-lifecycle.test.ts` (`biome check`, `typecheck`, `vitest run`) and `TURBO_FORCE=true pnpm check --strict --browser=none` cleanly off-GPU before opening Draft PR.
