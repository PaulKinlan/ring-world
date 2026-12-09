# 2026-12-09 render-model-pass (#1102)

Tool: Claude Code (Opus 5.5), project thread "Build the model render pass". Raw WebGPU only
(Paul's hard requirement, 2026-12-09): no engine, no new dependency.

## What I did

- Claimed #1102, draft PR #1125. Branch carries the contract-models PR (#1089) merged in
  until it lands on `main`.
- `packages/render/src/models/lod.ts`: `pickLod(projectedPx, out)` chooses a level by the
  bounding sphere's diameter in pixels (160 px / 40 px thresholds, ±0.2 octave cross-fade
  band), `projectedSizePx`, and `ditherKeepRange` which turns a cross-fade share and the
  instance's draw-distance `fade` into complementary dither ranges. No logarithm outside the
  bands. Node tests in `lod.test.ts`.
- `model.wgsl.ts`: uses the same `ModelSurfaceInput` / `ModelSurface` structs as
  render-model-weathering (PR #1128), so its `modelSurface()` drops in: the pass passes the
  model-space position, the local-frame normal and the ring's local up, the raw masks and the
  tint seed, and lights albedo, roughness, metallic and occlusion. When that lands, its
  material uniform needs a binding in the pass (group 0, binding 2 is free): a small
  follow-up for whoever wires it (models-integration #1116 or the weathering PR).
- Model nose (+z, glTF's forward, as the flycycle #1105 is built) points along +s at yaw 0;
  a browser test checks the nose direction and the yaw sense.
- `model.wgsl.ts`: placement (model axes to the local frame, yaw, scale, ring curvature tilt),
  the placeholder `modelSurface()` (neutral stone from the mask word: material id, baked AO,
  edge wear; render-model-weathering replaces this one function), the prepass (normal,
  roughness, flag byte 1, motion as terrain computes it), the lit shading (the terrain light
  model: star with `shadowAt`, hemisphere fill, `ambientAt` combined with the baked AO), and
  the shadow caster (`shadowCasterClip`, dithered draw-distance fade).
- `pass.ts`: `ModelPass`, flag `models`, order 230. `setInstances(packed, count)`, injected
  `getModel(index, lod)` (falls back to the nearest loaded level, coarser first). Once a frame
  (whichever of shadow, prepass or lit runs first, keyed by `frameSeq` and encoder) it sorts
  instances on the CPU into buckets by model, level and class (solid/fading, in/out of the
  camera frustum, dominant/other copy) so every draw is one contiguous instance range, and
  uploads them in one `writeBuffer`. Seven pipelines: prepass solid/fade, lit
  greater solid/fade, lit equal (no discard), shadow solid/fade. Shadow casters are never
  frustum-culled; only the dominant copy of a cross-fading instance casts.
- Proposed decision `docs/decisions/2026-12-09-model-placement-and-lod.md` (axes, yaw sense,
  LOD by screen size, pass order, GPU instance slot use).

## Checked (headless Chromium, SwiftShader WebGPU, in a cloud container)

`npx vitest run src/models` in packages/render: 20 tests pass.

- Discovery: found only with `?flags=models`, order between trees (220) and ground cover (240).
- Both shader modules compile.
- A 2 m cube 8 m ahead covers 191 of 4096 px; depth written; the depth at the front face is
  NEAR / distance to that face, so the winding is right (back faces culled, front kept).
- Zero instances: no render pass opened, colour bytes identical to the cleared frame.
  Behind the camera: no pixels, still one shadow entry.
- Prepass then lit at depth 'equal' gives the same depth and colour (max diff < 1e-3) as the
  lit pass alone; normalRoughness flag byte is 1 on the cube, sky keeps the clear.
- Cross-fade: two copies at complementary dither leave no hole where the solid cube covers.
- Shadow: with the star at the zenith, the cascade under the cube samples 0, 6 m to the side 1;
  with no instances it samples 1.
- Steady state (5 prepass + lit frames after the first): no `createBuffer`,
  `createBindGroup` or `createTexture`. `encode`, `prepass` and the shadow draw use
  preallocated typed arrays and reused descriptors; no closures or arrays per frame.

## Measurements

- CPU sort and upload, 4096 random instances over 2 km (about 800 on screen): median 0.8 ms,
  worst 3.9 ms, in this container's headless Chromium (CPU shared with the software GPU, so
  high). During a whole-workspace `pnpm check` (everything in parallel): mean 4.2 ms, worst
  30 ms, so the test asserts the median at 10x the budget, not the worst frame.
  Real budget: renderCpu 3 ms for the whole render worker. This is the main cost to watch: at
  many thousands of instances the scatter should move to compute (GPU-driven culling is out
  of this task's scope, as the task file says).
- GPU time (`gpu.models`, budget `modelsGpuMs` 0.8 ms): not measured, no real GPU here.
  The PR carries `needs-gpu-check`.

## Whole-workspace check

`pnpm check` here: everything passes except `apps/web` `src/flags/instant-class-switch.browser.test.ts`,
a known failure under the software GPU in this container (it fails the same way without this
change; CI decides).

## Left for later

- Real-GPU numbers (`pnpm bench --gpu-check`) and screenshots of the reference views, once
  `models-integration` (#1116) wires the store and worldgen sites.
- Level thresholds to tune in the workbench (`render-model-workbench`, #1113).
- GPU timing covers the lit pass only; the prepass and shadow draws are timed inside the
  prepass and shadow segments.
- Meshes are kept until the pass is destroyed; the store may want an evict call later.
- Environment note: Playwright here expected chromium_headless_shell-1255 but 1243 is
  installed; I linked 1255 to 1243 locally to run browser tests.

## 2026-12-09 12:55 UTC: per-model material names in the pass (#2320)

Paul chose per-model material names (card, 12:14 UTC; decision
`2026-12-09-per-model-material-names`). The pass now reads each model's role word
(material/names.ts, PR #2322):

- `ModelPass.setModelMaterials(models)` turns `materials` lists into role words; `setManifest`
  calls it with `manifest.models`. Callers of `setModelSource` call it themselves.
- Binding 2 of the models group: `modelRoles: array<u32>`, 257 words, slot 0 the identity and
  slot m + 1 model m's. Uploaded only when it changes.
- The model index reaches the shader in the integer part of the packed tint seed (slot 6):
  after packing (JS and WASM paths alike) `#tagRoles` adds m + 1 to the copies of every model
  whose word is not the identity, so models in the base order cost nothing and the WASM kernel
  is unchanged. The vertex shader splits seed and slot, reads the word once per vertex and
  passes it as a flat varying; `s.roles` is set for `modelSurface`, and the distant
  `modelSurfaceMacro` / `modelRoughnessMacro` now use `modelMaterialRole` instead of the raw id.
  Seeds keep 2^-14 resolution at most (enough for tint drift).
- Test: a cube whose faces name materials in another order renders within 1e-3 of its
  base-order twin, near (full surface) and past 100 m (macro path); with names cleared it
  differs, so the test can fail.
- GPU cost: one storage read per vertex and one flat varying; the `modelsGpuMs` (0.8 ms)
  check still needs a real GPU (`needs-gpu-check`).
