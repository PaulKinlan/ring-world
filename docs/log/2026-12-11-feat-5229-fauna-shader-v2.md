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
  - Wired directly to `#5228`'s native 12-float `atlas.vertices` (`FAUNA_VERTEX_BYTES === 48`)
    and `atlas.lodRanges` with zero copy, and exposes `setLodOverride(lod)` matching
    `packages/render/workbench/fauna.ts` (`#5227`).

## Real-GPU Metal 3 Close-Ups (`workbench/fauna.html`, `960×540` high, `0` console/GPU errors)

Captured via GPU readback (`window.__faunaWorkbench.captureFrame()`) on Apple Metal 3 (`f16=true`,
`lastCoalesced: true`, `0` console/validation errors) and visually inspected:

![Shader v2 all 5 fauna body plans lineup with grounded contact shadows](./2026-12-11-feat-5229-fauna-shader-v2/shader-v2-lineup-all.png)
![Shader v2 grazer close-up: dappled coat, glossy eye catchlight, darkened horns/hooves, grounded contact shadow](./2026-12-11-feat-5229-fauna-shader-v2/shader-v2-grazer.png)
![Shader v2 glider close-up: feather vane shading, glossy eye catchlight, keratin beak](./2026-12-11-feat-5229-fauna-shader-v2/shader-v2-glider.png)
![Shader v2 shoaler close-up: wet overlapping iridescent scales, glossy eyes, translucent fins](./2026-12-11-feat-5229-fauna-shader-v2/shader-v2-shoaler.png)
![Shader v2 burrower close-up: segmented metallic chitin carapace, luminous dorsal seams, grounded contact shadow](./2026-12-11-feat-5229-fauna-shader-v2/shader-v2-burrower.png)
![Shader v2 construct close-up: brushed alloy panels, obsidian glass visor Fresnel, crisp cyan optic core, hover contact shadow](./2026-12-11-feat-5229-fauna-shader-v2/shader-v2-construct.png)

## Real-GPU Metal 3 Measurements (`pass.browser.test.ts`, `f16=true`, `0` validation errors)

- `gpu.fauna` laptop (`1920×1080`, `drawn=264`, `calls=13`): **`p50 = 0.1629 ms`**, `p95 = 0.1667 ms`, `max = 0.1667 ms` (`n=16`, down 20% from `#5228`'s `0.2032 ms` via distance LOD0/1/2!)
- `gpu.fauna` hero (`2560×1440`, `drawn=517`, `calls=13`): **`p50 = 0.2478 ms`**, `p95 = 0.2550 ms`, `max = 0.2550 ms` (`n=16`, within `<= 0.25 ms` Metal 3 budget!)
- `512 fauna render.frame CPU`: **`0.2350 ms`** (`normalised = 0.2350 ms`, `factor = 1.00`, `drawn = 269`, `calls = 14`).
- `packages/render/src/fauna/` Node suites: `3/3` files, `20/20` tests PASS (`pass.test.ts` `6/6`, `fauna.test.ts` `9/9`, `wasm.test.ts` `5/5`).
- `packages/render/src/fauna/pass.browser.test.ts`: `3/3` Metal 3 WebGPU tests PASS (`468 ms`).
