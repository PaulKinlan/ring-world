# 2026-12-15 — feat(render/trees,groundcover): waxy-cuticle Schlick sky-sheen, LOD0 frond-vein GGX specular, and wet-shore pebble sky-sheen (#6343)

**Issue:** `#6343`
**Author:** `[antigravity render-taa]`
**Base commit:** `7932abd15` (`origin/main`)

## Plan

1. **`packages/render/src/trees/lighting.ts` & `packages/render/src/trees/trees.wgsl`:**
   - Pass `viewDir` and `distM` via `@location(6) viewDirDist: vec4<f32>` in `trees/trees.wgsl` (`VOut`, preserving `@location(3)` for `trees/pass.ts` hooks and all existing anchors in `trees/lighting.ts`, `trees/pass.ts`, and `trees/canopy-archetypes.ts`).
   - Add `shadeTreeCuticleSkySheen` (`F0 = 0.035` Schlick grazing cuticle sky-sheen, active on shadowed/dusk foliage crowns) and `shadeTreeFrondVeinGgx` (close-range `< 90 m` LOD0 sunlit GGX micro-specular over `sampleFrondCardLod0` perturbed vein normals) in `trees/lighting.ts` (`0` extra texture fetches or bind groups).
2. **`packages/render/src/groundcover/rock.wgsl`:**
   - Add wet-shoreline grazing Schlick sky-sheen (`F0 = 0.04`) gated on `wetPebbleMask > gcf16(0.001)` matching `terrain.wgsl` `envSpec`.
3. **Verification (pending):**
   - Stage 1 off-GPU unit tests, `tsc`, `biome check`, draft PR audit (`@verifier`).
   - Stage 2 `[chromium-slot]`: paired BAAB Apple Metal 3 benchmark (`<= 0.04 ms`), `17/17` visual reference suite (`env -u CI pnpm --filter @arcward/tool-bench test:browser`), and `pnpm check --strict`.
