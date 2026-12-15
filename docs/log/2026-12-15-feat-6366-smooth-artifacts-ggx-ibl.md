# 2026-12-15 — feat(render/artifacts): smooth lathe tessellation and upgrade fsArtifact to Schlick GGX + sky-horizon IBL (#6366)

**Issue:** `#6366`
**Author:** `[antigravity render-taa]`
**Base commit:** `e5d03f658` (`origin/main`)

## Summary

1. **High-tessellation Bezier lathes (`packages/render/src/artifacts/mesh.ts`):**
   - Upgraded `'high'` (`radialSides: 36 -> 56`, `tubeSides: 24 -> 32`, `bodySteps: [4, 6, 6, 5] -> [6, 9, 8, 6]`, `ringSteps: 5 -> 7`, `tubeSteps: 4 -> 6`; `10,960` welded outward-CW triangles, `6.4°` facets).
   - Upgraded `'low'` (`radialSides: 16 -> 24`, `tubeSides: 8 -> 14`, `bodySteps: [2, 4, 4, 3] -> [4, 6, 5, 4]`, `ringSteps: 3 -> 4`, `tubeSteps: 2 -> 3`; `<= 0.35x` high-tier triangles, keeping `low.vertexCount + high.vertexCount < 65_535` for shared `Uint16Array` LOD buffers).
2. **Schlick GGX + Sky-Horizon IBL (`packages/render/src/artifacts/artifacts.wgsl`):**
   - Upgraded `fsArtifact` from Blinn-Phong (`h4..h32`) + cubic Fresnel + flat `skyAmbient` to Cook-Torrance GGX NDF + Smith-Schlick visibility (`ggxScalar`, single `f32` division for `f16` precision) + 5th-power Schlick Fresnel (`specFresnel` via `V·H`, `envFresnel` via `N·V`) + analytical `reflect(-V, N)` sky-horizon & ground-bounce IBL (`envReflect` & `envSpecTerm`, zero extra texture fetches or bind groups, zero `pow()`, zero derivatives, zero `discard`, `ARTIFACT_HDR_CAP = 2.4`).
3. **Tests (`packages/render/src/artifacts/pass.test.ts`):**
   - Added WGSL assertions for `ggxScalar`, `visDenom`, `specFresnel`, `reflect(-V, N).z`, and `envSpecTerm` across both `f32` and `shader-f16`, and updated high/low LOD triangle & `< 65_535` shared `u16` vertex assertions (`8/8` tests pass).

## Verification

- **Stage 1 (off-GPU, ZERO Chromium):**
  - `packages/render/src/artifacts/pass.test.ts`: `8/8` passed (`732 ms`)
  - `CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict --browser=none` (`4b4ef6719`): passed in `54 s` (`7/7` tasks, `@arcward/web:test:node` `457/457` / `2750/2750`, `bundle-budget`).
- **Stage 2 (`[chromium-slot]`):**
  - `packages/render/src/artifacts/pass.browser.test.ts` (`apple · metal-3`, `f16=true`, `sw=false`): `3/3` passed (`1.58 s`), `showcaseRgb=214598`, `frozenDiff=0`, `optionBFiltered=2`, `occRgb=0`, **64-instance worst-case GPU frame `best=0.085 ms`** (`norm=0.085 ms`, cap `3.0 ms`).
  - Visual reference comparison (`env -u CI pnpm --filter @arcward/tool-bench test:browser`, `?flags=physical-artifacts` inactive): `ref-first-light 0.02%`, `ref-from-the-ridge 1.24%`, `ref-high-day 1.54%` (noted pre-existing Stage-2 async boot variance `1.54–4.72%` on `origin/main@ea305eb8d` in `#6373`), `ref-into-the-ground 1.43%`, `ref-into-the-star 0.17%`, `ref-long-dusk 0.04%`, `ref-under-the-plate 1.53–1.85%`.
  - Full `pnpm check --strict`: executed on final commit.
