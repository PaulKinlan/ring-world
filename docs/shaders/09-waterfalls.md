# Waterfalls, Mist, and Rim Cascades (`WaterfallsPass`)

Shader: `packages/render/src/waterfalls/waterfalls.wgsl`
Pass: `packages/render/src/waterfalls/pass.ts` (order `305`, `?flags=render-waterfalls`)

## Composition & Conventions

- Prepends `FRAME_UNIFORMS_WGSL`, `CYLINDER_MATH_WGSL`, `SKY_LIGHT_WGSL`, and `SKY_ATMOS_WGSL`.
- Binds `FrameUniforms` at `@group(0) @binding(0)` (`tools/check/src/wgsl.ts` Rule 1), reads opaque `depthTex` at `@binding(2)` (`depthReadOnly: true`), and reads instance storage buffers (`ribbonInstances`, `billboardInstances`, `volumeInstances`) at `@binding(3..5)` through one shared `@group(0)` layout.
- All three sub-pipelines (`vsRibbon/fsRibbon`, `vsVolume/fsVolume`, `vsBillboard/fsBillboard`) execute inside a single `GPURenderPassEncoder` (`loadOp: 'load'`, `storeOp: 'store'`, premultiplied alpha `{ one, one-minus-src-alpha }`) so Apple Metal 3 pays tile load/store once per frame when visible waterfalls exist and `0` passes when culled.

## Sub-Pipelines

1. **Flowing Ribbons (`vsRibbon` / `fsRibbon`)**:
   - Canonical indexed grid (`uNorm in [-0.5, 0.5]`, `vNorm in [-0.14, 1.0]`). Negative `vNorm` extends horizontally upstream (`-flowDir`) to seal cleanly into the feeding channel (`C0` continuous at `vNorm = 0`, zero lip gaps); positive `vNorm` arcs along a ballistic curve and tucks below `lipH - dropM`.
   - Places vertices & rotates analytical surface normals onto the curved ring cylinder via `cylinderCamRelPos` / `cylinderRotateNormal`.
   - Dry cascades (`kindId == 4`) shade as damp mineral-stained cliff chutes with zero flow or mist.
2. **Hero Ray-Marched Mist Volumes (`vsVolume` / `fsVolume`)**:
   - Outward-wound unit cube (`frontFace: 'cw'`, `cullMode: 'front'`, `depthCompare: 'always'`) aligned to the cylinder-rotated local waterfall basis so the camera can walk inside the volume without near-plane clipping.
   - Integrates IGN-jittered ray steps inside `[-1, 1]^3`, clipping `tFar` against scene depth reconstructed via `dot(rd, wf.camForward.xyz)` (`NEAR_M / rawD`).
3. **Soft Mist Billboards (`vsBillboard` / `fsBillboard`)**:
   - Camera-facing depth-faded spray puffs at `laptop` tier and kilometre-tall sunlit breakup columns for `rimCascade` landmarks (including 200+ km visibility). Uses continuous `sin^2(pi * phase)` lifecycles so mist never pops on cycle wrap.
   - Vertex shaders hoist `waterfallAtmosAt` per vertex/corner and use sine-free polynomial 2-octave FBM noise.
