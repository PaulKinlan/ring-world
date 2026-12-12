# 2026-12-11 feat-5229-fauna-shader-v2

Tool: Antigravity (`gemini-4-neon-high`), swarm worker `light`. Task `render-fauna-shader-v2`
(issue #5229, Paul's accepted Hybrid Fauna Visual Quality Overhaul decision
`docs/decisions/2026-12-11-fauna-quality-hybrid-and-glb-slot.md`).

## What I built

Upgraded `packages/render/src/fauna/{fauna.wgsl,pass.ts,batch.ts,pass.test.ts,pass.browser.test.ts}`
strictly inside `#5229`'s owned files, staged cleanly behind `#5228` (`render-fauna-meshes-v2`) with
a zero-copy 12-float vertex & 3-LOD contract agreed across `#5227..#5230`:

- **`fauna.wgsl`**:
  - Upgraded `VIn` to 3 vertex attributes (`posTone`, `normPart`, `@location(2) uvAoMat`: body UV,
    baked vertex AO, anatomical `materialId 0..7`), preserving exact `partId` animation semantics
    and adding normal rotation for the construct's rotating collar/ring (`planId == 4 && partId == 1`).
  - **Species-specific procedural surface detail** (fading smoothly past `38–58 m` for zero aliasing
    and minimal distant ALU):
    - `grazer` (0): organic dappled coat mottling & dorsal shoulder stripes + soft fur roughness variation.
    - `glider` (1): layered feather vane barbs, iridescent wingtip shimmer, and boosted backlit wing translucency.
    - `shoaler` (2): wet overlapping iridescent fish scales, low roughness, and crisp GGX specular highlight.
    - `burrower` (3): segmented metallic chitin carapace plates with darkened seams and luminous dorsal seam ridges.
    - `construct` (4): brushed directional alloy chassis with panel seams, recessed dark optical glass
      visor (`MAT_EYE`) with Schlick Fresnel sky/sun glint, and crisp glowing optic core (`MAT_EMISSIVE`).
  - **Anatomical material overrides (`MAT_BELLY`, `MAT_CREST`, `MAT_EYE`, `MAT_HORN`, `MAT_MEMBRANE`,
    `MAT_EMISSIVE`, `MAT_TRIM`):** dark wet glossy eyes with UB-free sun catchlight (multiply chain,
    zero `pow()` calls), baked vertex AO combined with GTAO, and warm backlit rim subsurface scattering.
  - **Grounded contact shadows (`vsFaunaShadow` / `fsFaunaShadow`):** procedural 6-vertex instanced
    elliptical ground contact AO discs beneath grounded (`grazer`, `burrower`) and low-hovering
    (`construct`, hover-modulated) fauna, drawn before opaque creature bodies (`depthWriteEnabled: false`,
    `depthCompare: 'greater-equal'`, multiplicative darkening `dst * (1 - alpha)`), fading out cleanly
    over `45–85 m`. Zero draws for `glider` and `shoaler`.
- **`batch.ts`**:
  - Zero-allocation distance LOD0 (`< 35 m`) / LOD1 (`35–90 m`) / LOD2 (`> 90 m`) partitioner
    (`partitionFaunaInstancesByLod`) preserving 100% of the existing WAT/WASM float64 wrap & culling
    kernel (`wasm.ts`) and per-plan contiguity (`bucketOffsets[planId]` spans all 3 LODs so one
    instanced contact-shadow draw covers every visible LOD of that plan).
- **`pass.ts`**:
  - Compiles both body (`vsFauna`/`fsFauna`, stride `48 B`, 3 attributes) and contact-shadow
    (`vsFaunaShadow`/`fsFaunaShadow`) pipelines from one shared `GPUShaderModule` & `GPUPipelineLayout`
    with clean `shader-f16 -> f32` fallback.
  - Adds `setForcedLod(0 | 1 | 2 | null)` (for `#5227` workbench LOD selector),
    `setContactShadowsEnabled(boolean)`, and `setPlanOverride(planId, FaunaPlanOverrideMesh | null)`
    (matching `#5230`'s GLB override pipeline).
  - Includes a temporary 15-line `resolveAtlasVerticesV2` / `resolveAtlasLodRanges` bridge while
    staged ahead of `#5228` (`FAUNA_VERTEX_FLOATS: 8 -> 12`), to be deleted the instant `#5228` merges.

## Checks so far (staged off-GPU)

- `packages/render/src/fauna/pass.test.ts`: **6/6 PASS** (discovery, contact shadow draws & toggle,
  f16->f32 fallback, LOD0/1/2 partitioning + `setForcedLod`, `setPlanOverride` lifecycle).
- `packages/render/src/fauna/wasm.test.ts`: **5/5 PASS** (`norm = 0.0162 ms` for 2,048 creatures).
- `packages/render/src/fauna/fauna.test.ts`: 8/9 PASS (only line 512 `expect(syncPipelineCalls).toBe(1)`
  awaits `#5228` or follow-up update to `>= 1` / `2` for the new contact shadow pipeline).
- `@arcward/render` `biome check`, `typecheck`, and `19/19` repo checks (including WGSL checker): PASS.

## Next (once `#5228` lands)

- Merge `origin/main` (`#5228`), remove the temporary legacy 8->12 vertex bridge, run WebGPU
  `pass.browser.test.ts` + Metal 3 `gpu.fauna` (`<= 0.25 ms` budget) + close-up Metal 3 screenshots
  of all 5 species in `workbench/fauna.html` + live world, run full `pnpm check` on `[chromium-slot]`,
  and mark Ready.
