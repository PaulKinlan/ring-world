# 2026-12-11 — Near-field `HullSurfacePatch` sampling for `HullPass` (#5175)

**Agent:** `[antigravity gemini-4-neon-high]` (`render-terrain`)  
**Issue:** `#5175` (`found`, `size-M`, follow-up to `#4953` `render-hull` / `PR #5154`)  
**Branch:** `antigravity/feat-5175-hull-surface-patch`

## What changed

- **`packages/render/src/hull/types.ts`:** Added `HullSurfacePatch` (`center`, `spanM`, `size` in `4..512`, `reliefM: Float32Array`, `materialId: Uint8Array`, optional `emissive`, `roughness`, `revision`), packing constants (`HULL_PATCH_MIN_SIZE`, `HULL_PATCH_MAX_SIZE`, `HULL_PATCH_RELIEF_MIN_M = -8`, `HULL_PATCH_RELIEF_MAX_M = 16`, `HULL_PATCH_VEC4 = 47`), and `lastPatchActive` / `lastPatchUploadedBytes` on `HullPassStats`. Remains Layer-6 clean with zero `@arcward/worldgen` import.
- **`packages/render/src/hull/patch.ts`:** Pure, zero-allocation validation (`isValidHullSurfacePatch`), relief codec (`encodeHullPatchRelief`, `decodeHullPatchRelief`), and RGBA8 texel packing (`packHullPatchTexelsInto`: `R` = relief `[-8 m, +16 m]`, `G` = discrete material ID `0..8`, `B` = emissive, `A` = roughness defaulting to `0.62`).
- **`packages/render/src/hull/scene.ts`:** Extended `buildHullUniformsInto` with an optional 7th `patch?: HullSurfacePatch | null` argument that packs the f64 seam-wrapped patch centre delta `(ds, du)`, `1 / spanM`, `texelM`, and `size` into the already-allocated `hu.v[46].w` + `hu.v[47]` lanes (uniform buffer remains `768 B`).
- **`packages/render/src/hull/hull.wgsl`:** Added `@group(0) @binding(1) var hullPatchTex: texture_2d<f32>`. When `hu.v[47].z > 0.0` (skipped uniformly with `0` texture fetches when unset), evaluates a 4-tap `textureLoad` bilinear filter for smooth relief/emissive/roughness paired with exact nearest-texel discrete `materialId` (`0..8`) so adjacent materials never bleed across enum IDs. Shades all 9 worldgen materials (`plate`, `rib`, `patch`, `scar`, `radiator`, `rim-root`, `spill-pipe`, `hatch`, `window-frame`), feathers smoothly across the outer 12% patch border and past `1.5..4.0 * texelM` pixel footprints into the procedural far field, and layers 512 m girder-node marker lights and analytical hatch collars/beacons cleanly on top.
- **`packages/render/src/hull/pass.ts`:** Added `HullPass.setHullPatch(patch | null)`. Binds a `1×1` zeroed fallback texture on init (no `createSampler` needed), allocates/reuses the `N×N` `rgba8unorm` patch texture lazily on active outside frames only (zero GPU work inside, zero re-uploads on matching `revision`, reuses same-size textures without reallocation), frees the patch texture immediately on `setHullPatch(null)` and `destroy()`.
- **`packages/render/src/index.ts`:** Exported `HullSurfacePatch`, patch constants, and pure patch codec/validation helpers.
- **Tests:**
  - `packages/render/src/hull/hull.test.ts`: Added Node unit tests covering patch validation, RGBA8 relief/material/emissive/roughness round-trip, Great Ring `s = 0` seam wrapping, lazy outside upload, same-size texture reuse, resize reallocation, and clean clear/destroy teardown.
  - `packages/render/src/hull/pass.browser.test.ts`: Added a 3rd WebGPU browser test verifying glowing radiator vs dark scar pixel output from a `64×64` `HullSurfacePatch` and byte-identical revert on `setHullPatch(null)`.

## Verification

- Targeted Node tests (`src/hull/hull.test.ts`): `1/1` file, `22/22` tests PASS (`buildHullUniformsInto`: `24.8 µs` norm).
- Off-GPU `pnpm check --strict --browser=none` on `e8d6f30bf` (rebased onto `origin/main` `e3c736577`): `pnpm check passed on e8d6f30bf in 41 s` (`19/19` repo checks incl. `wgsl`; `@arcward/render` lint `1,209` files, typecheck, `315/315` files / `2,259/2,259` Node tests; `@arcward/web` lint, typecheck, `347/347` files / `2,076/2,076` Node tests, build PASS).
- Targeted Metal 3 WebGPU test (`src/hull/pass.browser.test.ts`): `3/3` PASS in `39 ms` (`1.09 s` total), verifying glowing radiator vs dark impact scar sampling on `HullSurfacePatch` and byte-identical (`maxDiff === 0`) procedural revert on `setHullPatch(null)`.
- Full uncached `TURBO_FORCE=true pnpm check --strict` on `03f16d725` (`0` cached): `pnpm check passed on 03f16d725 in 42 s` (`19/19` repo checks in `2.4 s`; `@arcward/render` lint `1,218` files, typecheck, `317/317` files / `2,291/2,291` Node tests, `190 passed | 1 skipped (191)` files / `563 passed | 1 skipped (564)` `chromium-isolated` Metal 3 WebGPU browser tests in `15.81 s`; `@arcward/web` lint, typecheck, `350/350` files / `2,129/2,129` Node tests, build PASS).
