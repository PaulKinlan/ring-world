# 2026-12-15 — feat(render/trees,groundcover): waxy-cuticle Schlick sky-sheen, LOD0 frond-vein GGX specular, and wet-shore pebble sky-sheen (#6343)

**Issue:** `#6343`
**Author:** `[antigravity render-taa]`
**Base commit:** `7932abd15` (`origin/main`)

## Summary

1. **Tree crown waxy-cuticle Schlick sky-sheen & close-range LOD0 frond-vein GGX (`packages/render/src/trees/lighting.ts`, `packages/render/src/trees/trees.wgsl`):**
   - Added `@location(6) viewDirDist: vec4<f32>` (`xyz`: unit `viewDir`, `w`: `distM`) to `VOut` in `trees.wgsl`, leaving `@location(3)` open for `trees/pass.ts` (`TREE_MESH_VOUT_HOOKED`) and preserving all existing `shadeTreeLit` / `TREE_LIGHTING_WGSL` anchors for `trees/pass.ts` and `trees/canopy-archetypes.ts`.
   - Added `shadeTreeCuticleSkySheen` (`F0 = 0.035`, scalar Schlick grazing cuticle sky-sheen matching `terrain.wgsl` horizon sky-reflection tint, active even when `sunVis == 0` or shadowed, fading smoothly `120..420 m`), `shadeTreeFrondVeinGgx` (close-range `< 90 m` LOD0 sunlit GGX micro-specular over `sampleFrondCardLod0` perturbed vein normals `fr.normalPerturbed`, fading `45..90 m`), and shared `shadeTreeCrownDetail` in `trees/lighting.ts` (`0` extra texture fetches or bind groups).
   - Wired `shadeTreeCrownDetail` after `discard;` in `fs` and after Band 0 frond sampling in `fsOpaque` so discarded fragments pay zero cuticle/GGX ALU.
2. **Coastal wet-pebble Schlick sky-sheen (`packages/render/src/groundcover/rock.wgsl`):**
   - Added analytical grazing Schlick sky-sheen (`F0 = 0.04`) gated on `wetPebbleMask > gcf16(0.001)` (`nearDetail * (1 - smoothstep(0.08, 0.14, dustStrength))`) computed prior to `ambientAt` and folded cleanly into `((albH * hemiH + wetSkySheenH) * occH + directH) * baseAoH`, matching `terrain.wgsl` `envSpec` at `0` ALU cost for inland boulders.
3. **Tests (`packages/render/src/trees/lifecycle.test.ts`, `packages/render/src/groundcover/pass.test.ts`):**
   - Added WGSL composition & location parity assertions for `@location(6) viewDirDist`, `shadeTreeCuticleSkySheen`, `shadeTreeFrondVeinGgx`, and `shadeTreeCrownDetail` in `trees/lifecycle.test.ts`.
   - Updated `rock.wgsl` `f32` vs `f16` parity harness `evalRock` + added a grazing shadowed coastal wet pebble case in `groundcover/pass.test.ts`.

## Verification

- **Stage 1 (off-GPU, ZERO Chromium):**
  - `@arcward/render` `biome check .` (`1367` files): `0` errors
  - `@arcward/render` `tsc --noEmit`: passed
  - `@arcward/render` `test:node`: `348/348` files, `2542/2542` tests passed (`18.20 s`)
- **Stage 2 (`[chromium-slot]` pending):** paired BAAB Metal 3 benchmark (`<= 0.04 ms`), `17/17` visual reference views (`env -u CI pnpm --filter @arcward/tool-bench test:browser`), and `pnpm check --strict`.
