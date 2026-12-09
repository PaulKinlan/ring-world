# 2026-12-09 — `render-model-weathering` (`#1103`): colour-free model material (culture palette, ring condition, province)

- **Agent:** `[antigravity gemini-4-neon-high]` (`render-post`)
- **Task:** `docs/tasks/render-model-weathering.md` (`#1103`, Wave 14, Milestone M2)
- **Branch:** `antigravity/feat-1103-render-model-weathering`
- **Status:** Draft PR staged behind temporary `_contract-mirror.ts` matching `PR #1089` (`contract-models` / `#1095`) verbatim; will swap to `@arcward/core` imports, attach 4-condition × 3-province screenshots, and mark Ready once `#1089` lands on `main`.

## What changed

Implemented the colour-free 3D model material module strictly inside `packages/render/src/models/material/**` (zero edits to `packages/core`, zero colour textures or baked vertex colours):

1. **`packages/render/src/models/material/_contract-mirror.ts`**:
   - Temporary local mirror of `MODEL_MASK_BYTES = 4`, `MODEL_MASK = { materialId: 0, ambientOcclusion: 1, edgeWear: 2, spare: 3 }`, and `MODEL_MAX_MATERIALS = 8` matching `PR #1089` (`packages/core/src/models.ts`) verbatim, plus mask packing/unpacking helpers.
2. **`packages/render/src/models/material/weathering.ts`**:
   - `culturePalette(seed): Rgb[8]`: deterministic SplitMix64 generator producing an 8-slot linear RGB builder-culture palette (`[0.025, 0.88]`) paired with `CULTURE_SLOT_PBR` metallic/roughness/wear/rust/patina susceptibilities.
   - `weatherAmount(condition)`: maps `RingSpec.condition` (`pristine`, `weathered`, `failing`, `wrecked`) monotonically from none (`0`) to heavy (`1`) across `stains`, `rust`, `patina`, `roughnessBoost`, and `edgeWearScale`.
   - `accumulation(province, upFacing, condition?)` & `provinceAccumulationPreset(province)`: consumes `resolveProvinceSurfaceSet(province)` directly from `render-surface-materials` (`packages/render/src/terrain/materials/provinces.ts`), selecting `'snow'` (`blue-shelf`), `'moss'` (`redwold`, `bloom-downs`), or `'dust'` (`banded-reach`, `stillwater-pans`, `needle-sea`) on upward-facing surfaces (`upFacing > ~0.25`) with zero deposit on walls/overhangs.
   - `evaluateModelSurfaceCpu(...)`: deterministic CPU mirror of WGSL `modelSurface()`.
3. **`packages/render/src/models/material/uniforms.ts`**:
   - `MODEL_MATERIAL_UNIFORMS_BYTES = 368` (`23 × vec4<f32>`, std140 aligned), `MODEL_MATERIAL_BIND_GROUP_ENTRIES` (single uniform buffer binding only — zero colour textures or samplers), `createModelMaterialBindGroupLayout()`, `createModelMaterialBindGroup()`, and zero-allocation `writeModelMaterialUniforms(input, out?)`.
4. **`packages/render/src/models/material/material.wgsl.ts`**:
   - Exports `MODEL_MATERIAL_WGSL` and `modelMaterialWgsl(group = 1)` (`0..3`), defining `ModelMaterialUniforms`, `ModelSurface`, `modelSurface(masks: vec4<f32>, worldPos, worldNormal, upDir, tintSeed)` (directly consuming `MODEL_VERTEX_LAYOUT`'s `unorm8x4` `@location(3)` masks), and `modelSurfaceWord(maskWord: u32, ...)`.
   - Implements base colour by `materialId` + culture seed, per-instance `tintSeed` shift, procedural 3D noise grain (zero textures), metallic/stone edge wear, stains/rust/patina weathering by condition, upward-face province dust/snow/moss accumulation, and cavity AO shading.
5. **Tests:**
   - `packages/render/src/models/material/material.test.ts` (7 Node unit test suites covering `culturePalette`, `weatherAmount`, `accumulation`, `writeModelMaterialUniforms`, WGSL colour-free & group-rebinding checks, and CPU mirror parity).
   - `packages/render/src/models/material/material.browser.test.ts` (2 real WebGPU Chromium tests: compiling across `@group(0..3)` with `0` errors and rendering a colour-free banded sphere across conditions, 3 provinces, and per-instance `tintSeed`s on Apple Metal 3).

## Verification

- `node tools/check/src/cli.ts`: **PASS** (layers, imports, determinism, task files, wgsl).
- `pnpm exec biome check packages/render/src/models/material`: **7/7 PASS** (`0` errors, `0` warnings).
- `pnpm --filter @arcward/render typecheck`: **PASS**.
- `pnpm --filter @arcward/render exec vitest run --project node src/models/material/material.test.ts`: **7/7 PASS** (`207 ms`).
- Headless Chromium WebGPU (`chromium-isolated`, Apple Metal 3):
  - `src/models/material/material.browser.test.ts`: **2/2 PASS** (`923 ms`, `19 ms` GPU execution).
  - Verified WGSL compiles with `0` errors across `@group(0..3)`, sphere shading is non-flat (`stdDev > 0.05`), `pristine` vs `wrecked` differs clearly, all 3 provinces (`banded-reach` dust, `blue-shelf` snow, `redwold` moss) differ clearly on the upper hemisphere, and per-instance `tintSeed` varies visibly.

## Next steps (once `PR #1089` `contract-models` merges)

1. Merge `origin/main`, delete `_contract-mirror.ts`, and import `MODEL_LIMITS`, `MODEL_MASK`, `MODEL_MASK_BYTES` directly from `@arcward/core`.
2. Capture and attach the 4-conditions × 3-provinces WebGPU contact sheet screenshot for Paul's visual sign-off (`AGENTS.md` Rule 11).
3. Re-run `pnpm check` + WebGPU tests, mark PR Ready for review, and coordinate with `render-model-pass` (`#1102`) for Step 3 swap-in.
