# 2026-12-09 render-model-weathering (#1103)

Tool: Claude Code (Opus 5.5), project thread "Add weathering to models".

## What I did

Built the colour-free model material in `packages/render/src/models/material/`, raw
WebGPU/WGSL only:

- `palette.ts`: `culturePalette(seed): Rgb[8]` (number or bigint seed, deterministic; base
  hue, a harmony scheme, boldness, one of six metal families, warm or cool stone) and
  `MODEL_SLOT_FINISH` (roughness, metallic per slot). Slot meanings are a proposed decision:
  `docs/decisions/2026-12-09-model-material-slots.md`.
- `weathering.ts`: `weatherAmount(condition)` (pristine 0, weathered 0.35, failing 0.7,
  wrecked 1) and `weatherStages(amount)` (stain, rust, heavy).
- `province.ts`: `modelProvinceLook(province)` from the terrain's province surface sets
  (#161), so dust and cover use the ground's colours; cover is snow (ice or low snow line),
  moss, drift (sand, salt, dry soil) or none. `accumulation(province, upFacing)`.
- `material.wgsl.ts`: `modelMaterialWgsl(group, binding)` with `modelSurface(ModelSurfaceInput)
  -> ModelSurface { albedo, roughness, metallic, occlusion }`. Layers: palette by material id,
  per-instance value/hue drift and noise offset from the tint seed, edge wear to bare
  undercoat, run-off streaks and crevice grime, rust (iron) or verdigris (warm metals) and
  chalky paint fade, heavy blotches, province dust, then cover on upward faces (moss grows
  with age and shade). No texture or sampler is read. It returns surface properties only;
  lighting stays with the pass and the shared light model.
- `uniforms.ts`: 224-byte block (14 vec4), `writeModelMaterialUniforms()`, bind group layout
  descriptor and `createModelMaterialBindGroupLayout()`. The pass picks the group index.
- `preview.ts`: a test harness that raymarches a sphere or a small tower and shades it with
  `modelSurface()`, using made-up masks; its light is a harness stand-in, not the game's.
- `contract-mirror.ts`: local copy of `MODEL_MASK` etc. until `contract-models` (#1095,
  PR 1089) merges; then delete it and import from `@arcward/core`.

## Checks

- Node: 15 tests (palette range, determinism, variety, trim/glass darker, stages per
  condition, province covers, accumulation only on upward faces, uniform packing).
- Browser (SwiftShader): WGSL compiles; sphere under pristine/wrecked x redwold/blue-shelf
  gives four images that are not flat and pairwise differ; culture and tint seed change the
  image. Run locally with `ARCWARD_CHROMIUM=/opt/pw-browsers/chromium` in the cloud container
  (its Playwright browser build differs from the workspace's).
- Screenshots: `packages/render/src/models/material/__screenshots__/` (tower and sphere,
  two cultures, four conditions x three provinces). Regenerate with
  `VITE_MODEL_MATERIAL_SHOTS=1 pnpm vitest run --project chromium-isolated src/models/material/screenshots`.
- `pnpm --filter @arcward/render typecheck`, biome, and repo checks pass.

## Cost

The material is ALU only: about 9 value-noise lookups (3 fbm of 3 octaves) per fragment, no
texture reads. Not yet measured on a real GPU; the model pass (#1102) owns the timing.

## Left to do

- Swap the placeholder `modelSurface()` in `render-model-pass` (#1102) once it merges (step 3).
- Delete the contract mirror when #1095 merges.
- Visual sign-off is Paul's.
