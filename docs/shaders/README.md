# Arcward Living Shader Handbook

This folder documents the WebGPU (WGSL) rendering pipeline and every shader pass in
`@arcward/render` and `@arcward/light`. Every struct layout, byte offset, binding slot,
coordinate convention, and hardware constraint here matches the live code on `main`.
When a pass changes its WGSL or bindings, update its chapter in the same pull request.

See also:
- [04. Rendering approach](../design/04-rendering.md) — three-layer architecture and reversed Z.
- [21. Player movement and camera](../design/21-player-movement-and-camera.md) — precision rules 1–6.
- [33. Visual target](../design/33-visual-target.md) — No Man's Sky quality bar and reference views.
- [34. Rendering pipeline](../design/34-rendering-pipeline.md) — full 14-stage M1.5 pipeline and budgets.
- [Render pass conventions](../decisions/2026-12-08-render-pass-conventions.md) — discovery, clearing, winding, timing.

## Chapters

| File | Scope | Status |
| --- | --- | --- |
| [00-conventions.md](./00-conventions.md) | Coordinate frame, reversed Z, `FrameUniforms` (528 B), `@arcward/light` packing, precision rules, Apple Metal 3 & Dawn portability rules | Live (M1) |
| [01-sky.md](./01-sky.md) | Analytic ring sky, rim walls, shadow plates, starfield, `SKY_ATMOS_WGSL` (`order = 100`) | Live (M1) |
| [02-terrain.md](./02-terrain.md) | CDLOD instanced curved-cylinder terrain (`order = 200`) and `DepthProbePass` (`order = 250`) | Live (M1) |
| [03-post-and-debug.md](./03-post-and-debug.md) | ACES tone map, `debug-grid` (`order = 900`), and the 14-stage M1.5 shader roadmap | Live (M1) + M1.5 spec |

## Pipeline dataflow

### Active M1 frame (`packages/render/src/frame/renderer.ts`)

```mermaid
flowchart LR
  Clear["Clear Targets (rgba16float = 0, depth32float = 0)"] --> Sky["100: sky (analytic arch, rim walls, star, plates, air)"]
  Sky --> Terrain["200: terrain (instanced 65x65 CDLOD, depth greater, cw)"]
  Terrain --> Probe["250: depth-probe (on-demand compute, tests & bench)"]
  Probe --> Debug["900: debug-grid (raycast datum grid, ?flags=debug-grid)"]
  Debug --> Tone["ToneMap (Narkowicz ACES + sRGB)"]
  Tone --> Hooks["PostToneMapHook seam (planned: 3 Hz flash limit)"]
```

*(Wave 4 `300: atmosphere` from `#36` will slot between `200: terrain` and `900: debug-grid` once merged.)*

### Target M1.5 14-stage frame (`docs/design/34-rendering-pipeline.md`)

```mermaid
flowchart TD
  P20["20: Prepare compute (LUTs, scatter, cull, height shadows)"] --> P50["50: Shadows (2-4 CSM cascades)"]
  P50 --> P100["100: Sky (analytic arch + multi-scatter LUT)"]
  P100 --> P150["150: Prepass (depth, normalRoughness, motion, waterSurface)"]
  P150 --> P160["160: GTAO hero (half-res temporal -> ambient)"]
  P160 --> P200["200/220/240: Terrain, Trees, Ground Cover (depth equal, forward HDR)"]
  P200 --> P270["270: Scene Copy (color -> sceneCopy)"]
  P270 --> P275["275: Reflections (SSR + sky/arch probe -> reflection)"]
  P275 --> P280["280: Water (refraction + reflection)"]
  P280 --> P300["300: Atmosphere (froxel aerial perspective + light shafts)"]
  P300 --> P310["310: Clouds (quarter-res volumetric + temporal)"]
  P310 --> P800["800: TAA + Dynamic Res (history ping-pong + upscale)"]
  P800 --> P850["850: Post (luminance histogram, bloom, ACES, grade, flash limit)"]
  P850 --> P900["900: Debug"]
```

## Render targets

### Live M1 targets (`packages/render/src/frame/targets.ts`)

| Target | Format | Usage | Clear | Notes |
| --- | --- | --- | --- | --- |
| `scene colour` | `rgba16float` | `RENDER_ATTACHMENT \| TEXTURE_BINDING` | `(0, 0, 0, 1)` | Linear HDR scene radiance |
| `scene depth` | `depth32float` | `RENDER_ATTACHMENT \| TEXTURE_BINDING` | `0.0` (infinity) | Reversed Z, near `0.05 m`, compare `greater` |
| Swapchain / offscreen output | `bgra8unorm` / `rgba8unorm` (or `-srgb`) | `RENDER_ATTACHMENT` (+ `COPY_SRC` when readable) | Clear `(0, 0, 0, 1)` | Written by `ToneMap` |

### Planned M1.5 G-buffer and history targets (`docs/design/34-rendering-pipeline.md`)

| Target | Format | Scale | Written by | Consumed by |
| --- | --- | --- | --- | --- |
| `normalRoughness` | `rgba8unorm` (octahedral N, roughness, flags) | Internal | 150 Prepass | 160 GTAO, 275 Reflections |
| `motionVectors` | `rg16float` | Internal | 150 Prepass | 160 GTAO, 310 Clouds, 800 TAA |
| `waterSurface` | `rgba16float` (view depth, oct N, flags; the depth is coarse, about 0.5 m at 1 km, and not for placing reflection rays: #349) | Internal | 150 Prepass | 275 Reflections |
| `ambient` | `r8unorm` | Half (hero only) | 160 GTAO | 200/220/240 Opaque (`ambientAt`) |
| `sceneCopy` | `rgba16float` | Internal | 270 Scene Copy | 275 Reflections, 280 Water |
| `reflection` | `rgba16float` | Half (laptop) / Full (hero) | 275 Reflections | 280 Water |
| `history` (x2) | `rgba16float` | Output | 800 TAA | 800 TAA |

## GPU budgets and M1 baselines

| Pass / Stage | M1 budget (1080p iGPU) | M1.5 Laptop (1080p) | M1.5 Hero (1440p) | M1 measured (`apple metal-3`, 1080p low) |
| --- | ---: | ---: | ---: | --- |
| Prepare (compute) | — | 0.4 ms | 0.6 ms | — |
| Shadows | — | 0.6 ms | 1.2 ms | — |
| Sky (`order = 100`) | 1.5 ms | 0.5 ms | 0.6 ms | `2,318.2 fps` (`< 0.43 ms` total frame; #139) |
| Prepass | — | 0.4 ms | 0.4 ms | — |
| Ambient occlusion | — | 0.0 ms | 0.6 ms | — |
| Terrain (`order = 200`) | 4.0 ms | 1.8 ms | 2.2 ms | `1,177.8 fps` (`< 0.85 ms` total frame; `render.frame` CPU p50 `0.123 ms` / p95 `0.175 ms`; #143) |
| Trees & ground cover | — | 1.3 ms | 2.2 ms | — |
| Scene copy & reflections | — | 0.2 ms | 0.5 ms | — |
| Water | — | 0.6 ms | 1.2 ms | — |
| Atmosphere (`order = 300`) | 1.0 ms | 0.4 ms | 0.5 ms | Pending `#36` |
| Clouds | — | 0.9 ms | 1.4 ms | — |
| Temporal resolve & post | — | 0.7 ms | 0.6 ms | Included in `ToneMap` above |
| **Total GPU frame** | **8.0 ms** | **7.8 ms** | **12.0 ms** | Well inside M1 budget; see `#209` for Metal 3 timestamp note |

## Adding a new render pass

1. Create `packages/render/src/<feature>/pass.ts` default-exporting a `RenderPassFactory` (`() => RenderPass`) and `export const flag = '<feature>';` while staged behind a URL flag. `packages/render/src/frame/passes.ts` discovers `src/*/pass.ts` automatically — do not edit any pass registry.
2. Bind `ctx.frameUniforms` at `@group(0) @binding(0)` with `FRAME_UNIFORMS_WGSL` from `@arcward/core`.
3. Follow [00-conventions.md](./00-conventions.md): `loadOp: 'load'`, `depthCompare: 'greater'`, `frontFace: 'cw'`, zero per-frame heap allocations in `encode()`, and Apple Metal 3 WGSL rules.
4. Keep a pure TypeScript mirror of any non-trivial WGSL math (as in `packages/light/src/shader/light-mirror.ts`, `packages/render/src/sky/geometry.ts`, and `packages/render/src/sky/atmosphere.ts`) so Node unit tests verify shader equations bit-for-bit alongside WebGPU browser tests.
5. Add or update the corresponding `docs/shaders/NN-<pass>.md` chapter in the same PR.
