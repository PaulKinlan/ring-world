# 03. Tone Map, Debug Grid (`order = 900`), and M1.5 Shader Roadmap

## 1. ACES Tone Map (`packages/render/src/frame/tonemap.ts`)

Runs automatically inside `Renderer.frame()` after all registered `RenderPass` instances complete, converting linear HDR `scene colour` (`rgba16float`) into the display swapchain (or offscreen `TextureOutput`).

### Bind group layout (`@group(0)`)

| Binding | Stage | Resource | Format | Purpose |
| ---: | --- | --- | --- | --- |
| `0` | `FRAGMENT` | `frame: FrameUniforms` | Uniform (`528 B`) | Exposure in `frame.time.w` (defaults to `1.0` when `<= 0.0`) |
| `1` | `FRAGMENT` | `scene` | `texture_2d<f32>` (`rgba16float`) | Linear HDR scene colour (`textureLoad`, 1:1 pixel fetch) |

### Pipeline specialization & math

- **Pipeline constant:** `override SRGB_ENCODE: bool = true;` set to `0` when the canvas format ends with `-srgb`, `1` for linear `bgra8unorm`/`rgba8unorm`.
- **Curve:** Narkowicz (2015) fitted ACES filmic curve on `max(hdr, 0.0) * exposure`:
  ```wgsl
  clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), vec3<f32>(0.0), vec3<f32>(1.0))
  ```
- **Transfer:** Piecewise IEC 61966-2-1 sRGB (`12.92 * c` below `0.0031308`, `1.055 * c^(1/2.4) - 0.055` above).
- **Post-tone-map hook (`Renderer.addPostToneMapHook`):** Runs directly on the swapchain texture after `ToneMap.encode()` (designated seam for the accessibility 3 Hz flash limiter from `docs/design/30-accessibility.md`).

## 2. Debug Datum Grid (`order = 900`, `packages/render/src/debug/pass.ts`)

- **Flag:** `export const flag = 'debug-grid';` (only pass active in `renderer.browser.test.ts` unflagged/flagged baseline checks).
- **Targets:** writes `scene colour` (`rgba16float`, `loadOp: 'load'`) and `scene depth` (`depth32float`, `depthCompare: 'greater'`, writes `@builtin(frag_depth)`).
- **Bind group (`@group(0)`):**
  - `@binding(0)`: `frame: FrameUniforms` (`528 B`)
  - `@binding(1)`: `grid: Grid` (`16 B`: `origin.x = absS mod 1000`, `origin.y = signed distance to s = 0`, `origin.z = origin.u`, `origin.w = origin.h`, computed in float64 on CPU)
- **Method:** Ray-casts `h = 0` per pixel from `frame.invViewProj` (`t = camH / -dir.z`). Evaluates `fwidth()` anti-aliased lines at 1 m, 10 m, and 100 m intervals plus red centre line (`u = 0`) and green seam (`s = 0`) **before** `if (miss) { discard; }` so derivatives remain in uniform control flow. Writes exact reversed-Z depth `clamp(clip.z / clip.w, 0.0, 1.0)`.

## 3. M1.5 14-Stage Shader Roadmap (`docs/design/34-rendering-pipeline.md`)

As M1 completes (`#36` `render-atmosphere`, `#35` `light-artificial`, `#40` `m1-integration`), M1.5 expands the pipeline to 14 ordered passes under `contract-render-hifi`. Each pass will add its own `docs/shaders/NN-<pass>.md` chapter when implemented:

| Order | Pass | Inputs -> Outputs | Key Algorithm & Reference | Laptop (1080p) | Hero (1440p) | Budget (L / H) |
| ---: | --- | --- | --- | --- | --- | ---: |
| 20 | **Prepare (compute)** | `RingSpec`, height tiles, weather -> LUTs, indirect draw args, height/cloud shadow maps | Hillaire (2020) flat-slab transmittance & multi-scatter LUTs; GPU scatter/cull; height-field ray-marched sun shadows | Rebuild on change; 16-slice froxel | 32-slice froxel + light shafts | `0.4 / 0.6 ms` |
| 50 | **Shadows** | Opaque casters -> CSM depth array | Texel-snapped Cascaded Shadow Maps + PCF/Vogel filtering | 2 cascades × 1024 | 4 cascades × 2048 | `0.6 / 1.2 ms` |
| 100 | **Sky** | Overview + LUTs -> `scene colour` | Analytic cylinder/rim/plates + multi-scatter LUT + arch brightness dial | Full res | Full res | `0.5 / 0.6 ms` |
| 150 | **Prepass** | Opaque + water geometry -> `depth`, `normalRoughness` (`rgba8unorm`), `motionVectors` (`rg16float`), `waterSurface` (`rgba16float`) | Depth-only + octahedral normal packing + camera/object velocity | Internal res (60–75%) | Internal res (75–100%) | `0.4 / 0.4 ms` |
| 160 | **Ambient Occlusion** | `depth`, `normalRoughness`, `motionVectors` -> `ambient` (`r8unorm`) | Jimenez et al. (2016) GTAO at half res + temporal accumulation | Off (baked horizon only) | Half res + temporal | `0.0 / 0.6 ms` |
| 200 | **Terrain** | Height/material arrays, CC0 detail library, `ambient`, shadows -> `scene colour` | CDLOD (`depthCompare: 'equal'`), 2–4 layer height-blended CC0 surfaces, triplanar cliffs | 2 layers, 1K maps | 4 layers, 2K maps | `1.8 / 2.2 ms` |
| 220 / 240 | **Trees & Ground Cover** | Indirect instances, `ambient`, shadows -> `scene colour` | GPU-culled instanced trees/impostors + vertex-shader grass blades + subsurface foliage + wind | Low density | High density + contact shadows | `1.3 / 2.2 ms` |
| 270 | **Scene Copy** | `scene colour` -> `sceneCopy` | Texture-to-texture copy for refraction and SSR | Internal res | Internal res | incl. in 275 |
| 275 | **Reflections** | `depth`, `normalRoughness`, `waterSurface`, `sceneCopy`, sky probe -> `reflection` (`rgba16float`) | Hi-Z / linear screen-space reflections + sky/arch probe fallback; wet opaque additive | Probe + half-res water SSR | Full-res SSR + probe | `0.2 / 0.5 ms` |
| 280 | **Water** | `sceneCopy`, `reflection`, `depth`, weather -> `scene colour` | Gerstner/FFT normals, depth-based Beer-Lambert absorption, refraction, Fresnel reflection (`docs/design/35-water.md`) | Half-res reflection | Full-res reflection | `0.6 / 1.2 ms` |
| 300 | **Atmosphere** | `depth`, froxel LUT, shadows -> `scene colour` | Flat-slab aerial perspective matching `SKY_ATMOS_WGSL` (`< 1%` horizon seam) + optional froxel shafts | 16 slices | 32 slices + light shafts | `0.4 / 0.5 ms` |
| 310 | **Clouds** | 3D shape/detail noise, weather, `depth`, `motionVectors` -> `scene colour` | Quarter-res blue-noise ray march, Henyey-Greenstein dual-lobe + Wrenninge multiple-scattering octaves + powder term + temporal reprojection | 32 steps, 3 light steps | 96 steps, 6 light steps | `0.9 / 1.4 ms` |
| 800 | **TAA** | `scene colour`, `motionVectors`, `history` -> `history` | Halton sub-pixel jitter, Karis YCoCg variance-clipped neighbourhood clamping, dynamic-res upscaling | 60–75% -> 1080p | 75–100% -> 1440p | incl. in 850 |
| 850 | **Post** | `history` -> swapchain | 256-bin log luminance histogram auto-exposure, dual-Kawase HDR bloom mip chain, ACES filmic tone map, art grade, vignette/grain, 3 Hz flash limit | 1080p | 1440p | `0.7 / 0.6 ms` |

## 4. Follow-up deliverables in `#187`

This PR (PR 1 of `#187`) delivers the Living Shader Handbook (`docs/shaders/`). Follow-up PRs under `#187` will add:
- **Composable WGSL snippet library (`packages/render/src/wgsl/`):** Shared includes (`frame_uniforms`, `octahedral`, `lighting`, `atmosphere_common`, `noise`) plus static `tools/check` validation for `@group`/`@binding` contracts and Apple Metal 3 portability rules (`#165`).
- **Live `?flags=shader-debug` inspector:** Single-key/URL buffer visualizer cycling `depth`, `normals`, `roughness`, `motion`, `gtao`, `csm-cascades`, `cloud-shadow`, `reflection`, `luminance-hist`, and terrain LOD heatmaps.
