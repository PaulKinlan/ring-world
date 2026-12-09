# Session log: Organic per-vertex tree canopy internal AO, lobe foliage variation, and root-collar/bark depth (#1180)

- **Date:** 2026-12-09
- **Agent:** Antigravity (Gemini 4 Neon, `bank-lip`)
- **Issue:** #1180
- **Branch:** `antigravity/feat-1180-tree-canopy-depth`

## What changed

Replaced flat single-RGB leaf and bark shading across both instanced Band 0/1 tree meshes (`trees.wgsl`) and baked Band 2 impostors (`impostor-bake.wgsl` + `impostors.ts`) with deterministic organic surface depth at **0.000 ms extra fragment cost** and **0 B extra VRAM**:

1. **`packages/render/src/trees/lighting.ts`**:
   - Exported `TREE_SURFACE_VARIATION_WGSL` (prepended into `TREE_LIGHTING_WGSL`) defining `shadeTreeVertexAlbedo(modelPos, modelNormalY, heightM, radiusM, isLeaf, instTint, bark, leafA, leafB)`:
     - **Canopy internal self-AO & sunlit outer crown-tip gradient (`isLeaf`)**: combines normalized crown height (`0.36 * hNorm`), radial distance from trunk (`0.34 * rNorm`), and upward normal orientation (`0.30 * (0.5 + 0.5 * upN)`) to darken deep interior/under-crown foliage down to `0.64×` while gently brightening outer sunlit crown tips up to `1.12×`.
     - **Per-lobe foliage tint variation**: adds a deterministic `±0.16` 3D trigonometric wave around each tree's `leafA`/`leafB` instance tint so adjacent crown lobes separate naturally.
     - **Trunk & limb depth (`!isLeaf`)**: adds root-collar grounding occlusion (`0.72×` below `hNorm < 0.14`), soft under-canopy trunk shade (`hNorm` `0.45..0.85`), and azimuth-modulated vertical bark furrow contrast (`0.88..1.08×`), with `atan2` guarded by `rSq > 1e-8` so `(0, y, 0)` vertices never produce `NaN`.
2. **`packages/render/src/trees/trees.wgsl`**:
   - Updated `vs()` to evaluate `shadeTreeVertexAlbedo(...)` per vertex using `in.position`, `in.normal.y`, `bucket.dims.xy`, and `palette.entries[spIdx]`. Preserved every `pass.ts` WGSL string-replacement anchor verbatim.
3. **`packages/render/src/trees/impostor-bake.wgsl` & `packages/render/src/trees/impostors.ts`**:
   - Repurposed the already-allocated `pad: vec4<f32>` tail of `BakeUniforms` (`64 B`, `4 × vec4<f32>`) as `dims: vec4<f32>` (`x: heightM`, `y: radiusM`), populated in `ImpostorAtlas.encodePending` from `alloc.heightM` and `alloc.radiusM`.
   - Passed `modelPos` (`in.position`) from `vs` to `fs` and added a standalone matching `shadeBakeAlbedo(...)` inside `impostor-bake.wgsl` (preserving standalone WGSL compilation and existing `FRAGMENT`-only `palette` bind-group visibility) so Band 2 impostors cross-fade seamlessly with Band 0/1 meshes.
4. **`packages/render/src/trees/impostors.test.ts`**:
   - Added unit coverage verifying shader wiring, standalone `impostor-bake.wgsl` compilation invariants, `atan2` zero-radius guard, numerical interior/tip/root-collar/under-canopy shading contrast, and `(0, 0, 0)` origin finiteness.

## Verification & measurements

- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions`).
- `pnpm --filter @arcward/render typecheck`: **PASS** (`tsc --noEmit`).
- `pnpm --filter @arcward/render lint`: **PASS** (`361` files checked, `0` issues).
- `pnpm --filter @arcward/render exec vitest run --project node src/trees/`: **6/6 files, 33/33 tests PASS**.
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/trees/pass.browser.test.ts`: **1/1 file, 8/8 tests PASS** (`warm encode CPU max=0.150 ms`, budget `3 ms`).
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/frame/hifi.browser.test.ts`: **1/1 file, 4/4 tests PASS**.
- `node tools/bench/visual/cli.ts --hardware` (`apple · metal-3`, `1920×1080`): **4/4 PASS**:
  - `ref-first-light`: `0.08%` changed (`mean Δ=0.18`)
  - `ref-from-the-ridge`: `0.78%` changed (`mean Δ=0.54`)
  - `ref-into-the-star`: `0.15%` changed (`mean Δ=0.18`)
  - `ref-long-dusk`: `0.03%` changed (`mean Δ=0.02`)
- Real Apple Metal 3 benchmark (`node tools/bench/src/cli.ts great-noon-walk --headless --duration 5 --chrome-arg --enable-dawn-features=disable_timestamp_query_quantization`, `1920×1080 high`):
  - `render.frame`: `1.05 ms` p50 / `2.02 ms` p95
  - `gpu.trees`: `0.00 ms` p50 / `0.00 ms` p95 (zero extra fragment cost; zero extra VRAM)
  - `gpu.prepass`: `1.54 ms` p50, `gpu.terrain`: `1.43 ms` p50, `gpu.shadows`: `0.74 ms` p50
