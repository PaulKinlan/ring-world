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
  - `pnpm check --strict --browser=none` (`0d5a86ab2`): passed in `91 s`
- **Stage 2 (`[chromium-slot]`):**
  - **Visual reference suite (`env -u CI pnpm --filter @arcward/tool-bench test:browser`, `apple · metal-3`):** `17/17` passed (`15.93 s`), all 7 views `<= 1.52%` (`< 2.5%`):
    - `ref-first-light`: `0.02%` (`13/57600 px`, `mean Δ=0.18`)
    - `ref-from-the-ridge`: `1.24%` (`717/57600 px`, `mean Δ=0.67`)
    - `ref-high-day`: `1.52%` (`877/57600 px`, `mean Δ=1.84`)
    - `ref-into-the-ground`: `1.39%` (`799/57600 px`, `mean Δ=1.66`)
    - `ref-into-the-star`: `0.17%` (`98/57600 px`, `mean Δ=0.26`)
    - `ref-long-dusk`: `0.04%` (`23/57600 px`, `mean Δ=0.18`)
    - `ref-under-the-plate`: `1.34%` (`770/57600 px`, `mean Δ=1.83`)
  - **Paired BAAB Apple Metal 3 hardware benchmarks (`--headless --duration 6`, `A = origin/main@8ab1ebe18`, `B = 6247af023`):**
    - `great-forest-walk` (`low`, 868 live trees/tile): `gpu.trees` `0.089 -> 0.089 ms` (`+0.001 ms`), `gpu.groundcover` `0.043 -> 0.029 ms` (`-0.013 ms`), `gpu.frame` `4.372 -> 4.452 ms` (`+0.080 ms`)
    - `macbook-coastal-high` (`high`, `2880x1800`, coastal trees + wet pebbles): `gpu.trees` `0.030 -> 0.032 ms` (`+0.002 ms`), `gpu.groundcover` `0.028 -> 0.028 ms` (`+0.001 ms`), `gpu.frame` `11.614 -> 11.040 ms` (`-0.574 ms`)
    - `ref-high-day` (`high`): `gpu.trees` `0.090 -> 0.089 ms` (`-0.001 ms`), `gpu.groundcover` `0.027 -> 0.027 ms` (`+0.000 ms`), `gpu.frame` `9.024 -> 9.274 ms` (`+0.250 ms`)
    - Both `gpu.trees` and `gpu.groundcover` are within `<= +0.002 ms` (`<= 0.04 ms` Metal 3 budget).
  - **Full `pnpm check --strict`:** executed on final commit.
