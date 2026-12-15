# 2026-12-15 — feat(render/artifacts): smooth lathe tessellation and upgrade fsArtifact to Schlick GGX + sky-horizon IBL (#6366)

**Issue:** `#6366`
**Author:** `[antigravity render-taa]`
**Base commit:** `e5d03f658` (`origin/main`)

## Plan

1. **`packages/render/src/artifacts/mesh.ts`:**
   - Smooth high-tier Bezier lathes (`radialSides: 36 -> 56`, `tubeSides: 24 -> 32`, `bodySteps: [4, 6, 6, 5] -> [6, 9, 8, 6]`, `ringSteps: 5 -> 7`, `tubeSteps: 4 -> 6`) and low-tier lathes (`radialSides: 16 -> 24`, `tubeSides: 8 -> 14`, `bodySteps: [2, 4, 4, 3] -> [4, 6, 5, 4]`, `ringSteps: 3 -> 4`, `tubeSteps: 2 -> 3`), keeping `low.vertexCount + high.vertexCount < 65_535` for `Uint16Array` shared LOD buffers and preserving substantial low-tier savings (`<= 0.35x` high tris).
2. **`packages/render/src/artifacts/artifacts.wgsl`:**
   - Upgrade `fsArtifact` from Blinn-Phong (`h4..h32`) + cubic Fresnel + flat `skyAmbient` to `F0` Schlick 5th-power Fresnel + normalized GGX NDF + Smith-Schlick visibility + analytical `reflect(-V, N)` sky-horizon IBL (`zero pow()`, `zero derivatives`, `zero discard`, safe `f16` / `f32` fallback, `ARTIFACT_HDR_CAP = 2.4`).
3. **`packages/render/src/artifacts/pass.test.ts`:**
   - Update high/low LOD triangle budget assertions and add WGSL assertions for Schlick GGX + Smith visibility + `reflect(-V, N)` sky-horizon IBL.
4. **Verification (pending):** Stage 1 off-GPU `pnpm check --strict --browser=none`, then Stage 2 `[chromium-slot]` paired BAAB Metal 3 (`<= 0.015 ms`), `17/17` visual refs, and `pnpm check --strict`.
