# 34. Rendering pipeline for the high-fidelity bar

Section 33 sets the visual target. This section says how the renderer reaches it inside
the performance-first architecture: WebGPU in a render worker (14), passes discovered by
folder (plan section 8), one shared model of light and air, and a frame budget that every
pass owns a share of (08). M1's passes (sky, terrain, atmosphere) are the base; this is
the M1.5 "it looks right" layer on top of them (decision
`2026-12-08-rr6-m1-scope-and-contracts`).

`demos/proof-of-look/` is a working, single-folder WebGPU version of most of this
pipeline. It is a proof, not the engine: its code is written for clarity, not for the
package boundaries below, and its numbers on a real GPU are still to be measured.

## Principles

1. **One light model.** The star, the sky, aerial perspective, clouds, surface light and
   reflections all read the same atmosphere functions and the same star radiance. There
   is no separate "fog colour" anywhere.
2. **Everything physically based, then graded.** Linear HDR light, physically based
   materials, a filmic tone map, then an art grade. Art dials (haze, arch brightness,
   bloom) are explicit, named and recorded (decision 0011).
3. **Every effect has a tier.** Each technique below has a hero setting, a laptop
   setting and an off switch, chosen by `QualityLevel` (decision
   `2026-12-08-visual-quality-tiers`).
4. **Temporal by default.** Expensive effects (clouds, ambient occlusion, reflections,
   shadow filtering) are computed at reduced rate or resolution and resolved over frames
   with temporal anti-aliasing. That is how the bar fits in the budget.
5. **GPU-driven where it counts.** Scattering, culling and level-of-detail selection for
   vegetation and props run in compute and draw with indirect draws, so CPU time does not
   grow with what is on screen.

## The frame (M1.5)

Passes in order. Orders marked new need the contract change in task `contract-render-hifi`.

| Order | Pass | What it does | Owner task |
| --- | --- | --- | --- |
| 20 (new) | Prepare | Compute: atmosphere look-up tables when the star or ring changes; vegetation and prop scatter, culling and indirect arguments; terrain and cloud shadow maps | `render-atmosphere-hifi`, `render-trees`, `render-shadows`, `render-clouds` |
| 50 (new) | Shadows | Cascaded shadow maps for trees, props and player-built things | `render-shadows` |
| 100 | Sky | As M1, plus the multiple-scattering look-up table, rim walls and arch with its own air | `render-sky` (M1), `render-atmosphere-hifi` |
| 150 (new) | Prepass | Depth, `normalRoughness` and motion vectors for terrain, trees and ground cover (their depth-only variants), plus the water surface into `waterDepth` and `waterSurface`; nothing is lit yet | `render-hifi-integration` (draws), the opaque and water tasks (their variants) |
| 160 (new) | Ambient occlusion | Ground-truth ambient occlusion at half resolution from the prepass depth and normals, resolved temporally, into the `ambient` target (hero); laptops skip it and use the baked horizon term | `render-ambient` |
| 200, 220, 240 | Terrain, trees, ground cover | Opaque geometry, forward shaded with depth test `equal` against the prepass; reads this frame's `ambientAt(...)` and `shadowAt(...)`; writes HDR colour | M1 and plant tasks; hooks from `render-hifi-integration`; materials from `render-surface-materials` |
| 270 (new) | Scene copy | Copies scene colour (and depth) after opaque into `sceneCopy` | `render-hifi-integration` |
| 275 (new) | Reflections | Screen-space reflections with a sky-and-arch probe fallback, traced from wet opaque surfaces and from the water surface in `waterDepth` / `waterSurface`, against `sceneCopy`, into the `reflection` target | `render-reflections` |
| 280 (new) | Water | After opaque; reads `sceneCopy` for refraction and this frame's `reflectionAt(...)` (35), offset by the wave normal | `render-water` (from 35) |
| 300 | Atmosphere | Aerial perspective from a froxel volume, matched to the sky | `render-atmosphere` (M1), `render-atmosphere-hifi` |
| 310 (new) | Clouds | Volumetric clouds, quarter resolution with temporal reprojection, composited against depth | `render-clouds` |
| 800 (new) | Temporal resolve | TAA with upscaling from the internal resolution; dynamic resolution | `render-taa` |
| 850 (new) | Post | Exposure from a luminance histogram, bloom, tone map, grade, vignette and grain, then the flash limit (30) | `render-post` |
| 900 | Debug | As M1 | `render-core` |

The M1 sky pass draws at a local order of 260 (after the opaque passes, before the scene
copy) so early-Z skips every pixel they cover (#338). The table's 100 runs before the prepass
at 150 (passes run in ascending order), when no depth exists yet, so returning to 100 would lose
that saving. Keep the sky after depth exists (after 150) when the prepass lands, and update
`PASS_ORDER.sky` in `packages/core` to match then.

Similarly, the scene-space `DebugGridPass` (`?flags=debug-grid`) draws depth-tested HDR lines
into `ctx.colorView` at local order `790` (`PASS_ORDER.resolve - 10`, after `clouds` at 310 and
strictly before `resolve` at 800 and `post` at 850) so TAA resolve and post-processing capture
and tone-map its output instead of presenting an earlier snapshot (#455). `PASS_ORDER.debug`
(900) remains reserved for post-presentation overlay debug passes.

### Targets

| Target | Format | Why |
| --- | --- | --- |
| Scene colour | `rgba16float` | HDR light (M1) |
| Depth | `depth32float`, reversed Z | M1 |
| Normal and roughness | `rgba8unorm` (octahedral normal, roughness, material flags) | Ambient occlusion, reflections, decals |
| Motion vectors | `rg16float` | Temporal resolve and reprojection of clouds and occlusion |
| Scene colour copy | `rgba16float`, made at order 270 | Water refraction (35), reflections |
| Ambient | `r8unorm`, half resolution (hero only) | Written at 160, read by the lit passes through `ambientAt(...)`; it scales only the ambient (sky and bounce) term, never direct light |
| Water depth | `r32float` (reversed-Z clip depth `in.pos.z`; `0.0` = no water, point-sampled via `textureLoad`) | Written in the prepass alongside `waterSurface` while read-only testing opaque depth, so reflections start rays at full 32-bit precision with zero VRAM increase (`4 + 4 = 8 B/px`; decision `2026-12-08-water-surface-depth-precision`, #349) |
| Water surface | `rgba8unorm` (octahedral normal `.rg`, roughness/foam `.b`, water kind/flags `.a`) | Written in the prepass alongside `waterDepth`, so reflections can trace from water before the water pass shades it |
| Reflection | `rgba16float`, half resolution on laptops | Written at 275, read by water at 280 (wet opaque surfaces get theirs added at 275 directly) |
| History | `rgba16float` x2 | Temporal resolve |

Why this order: lighting must read this frame's occlusion, so occlusion needs depth and
normals before the lit passes (the prepass); water must read this frame's reflections,
so reflections run after the scene copy and before water. Wet opaque surfaces get their
reflection added in the same 275 pass, which writes it straight into scene colour.
`render-hifi-integration` owns the prepass, the copy and the hooks the lit passes call.

The demo uses 4x multisampling instead of TAA because it is simpler for a single file.
The engine uses TAA because it also resolves the reduced-rate effects, which is where
the budget comes from.

## Techniques, by pillar of 33

### Light and air (pillars 1, 2, 7)

- **Atmosphere:** Hillaire's method (2020) adapted to the flat slab of air over the ring
  floor (04): transmittance, multiple-scattering, sky-view and aerial-perspective
  (froxel) look-up tables, rebuilt only when the star, the ring or the weather changes.
  Rayleigh, Mie and ozone with per-ring coefficients, so every ring's sky differs.
- **Star light** at a point is the star's radiance times the transmittance of the slab
  towards it; the same function lights surfaces, clouds and the air.
- **Sky light** on surfaces comes from the sky itself: a compute pass integrates the
  sky-view table (including the arch) into irradiance (a low-order spherical harmonic,
  or up, side and down terms as in the demo) each time the light changes.
- **The arch** keeps M1's analytic ray-cylinder sky pass, now lit by the same star with
  its own thin air (a blue limb when seen edge-on), and with a named brightness dial.
- **Light shafts:** from the froxel volume using the shadow maps and the cloud shadow
  map (hero tier); off on laptops.

### Clouds (pillar 3)

- Ray-marched volumetric layer: coverage from the weather function (23), shape and
  detail noise baked once into small 3D textures (the demo evaluates noise directly,
  which is slower), height profiles per cloud type, Henyey-Greenstein phase with a
  back lobe, a multiple-scattering approximation (Wrenninge's octaves) and the powder term.
- Rendered at quarter resolution with a blue-noise offset, reprojected and blended over
  frames, then upsampled with depth awareness; composited by depth so clouds sit in front
  of distant mountains.
- **Cloud shadows:** one top-down cloud shadow map per frame, read by every surface.
- The arch's clouds come from the same weather function at low detail.

### Ground (pillars 4, 5, 6)

- Terrain shape from erosion-like noise inside province operators (03, 15); the
  generator owns this. The renderer adds detail: a procedural micro-height near the
  camera and normals from the height texture per pixel, not per vertex.
- **Materials** (decision `2026-12-08-hybrid-surface-textures`): a library of about
  twelve scanned CC0 surfaces, stored as greyscale height, normal and roughness (no
  colour), compressed (BC on desktop, with an uncompressed fallback), streamed after
  first view. Terrain blends up to four layers per pixel by slope, height, moisture and
  the province's material set, height-based so rocks poke through sand. Colour comes from
  the province palette. Triplanar on steep faces; detail fades to the layer's average
  with distance, so there is no tiling far away.
- **Vegetation:** the plant tasks (`render-trees`, `render-ground-cover`) own geometry
  and level of detail. The bar adds: translucent foliage shading, wind from the weather
  field, shadows from `render-shadows`, ambient occlusion under canopies, and forest
  colour that continues into the terrain material beyond the last impostor.

### Shadows and ambient light (pillars 1, 6)

- **Terrain self-shadowing** from the height field, marched towards the star in compute
  when the star moves (soft, cheap, reaches the horizon). The demo does this.
- **Cascaded shadow maps** (laptop 2 cascades at 1024, hero 4 at 2048) for trees, props
  and structures, with texel snapping and filtered edges.
- **Contact shadows** in screen space for grass and small rocks (hero).
- **Ambient occlusion:** terrain horizon occlusion baked with the height tiles, plus
  screen-space GTAO at half resolution (hero; laptop uses the baked term only), made at
  order 160 from the prepass and applied by the lit passes to their ambient term only.

### Water (pillar 8)

As in 35. This section supplies its inputs: the scene colour copy, the normal target,
the reflection pass (order 275, before water at 280) and the sky probe. The water task
adds a depth-only variant of its surface to the prepass so reflections can start from it. The demo shows that analytic water with a
screen-space reflection already doubles the far shore.

### Image stability and the camera (pillar 9, 10)

- TAA with upscaling and jitter; dynamic resolution holds 60 frames per second by
  moving the internal resolution between 60% and 100% of the output.
- Every level-of-detail change cross-fades (dithered, resolved by TAA).
- Exposure adapts from a luminance histogram over about a second; it never pumps when
  you look at the star.
- Post order: bloom (from the HDR image, mip chain), exposure, filmic tone map, grade,
  vignette, grain, then the flash limit. Each has an accessibility dial (30).

## Quality tiers

| Setting | Laptop (integrated GPU) | Hero (gaming GPU) |
| --- | --- | --- |
| Output | 1080p | 1440p |
| Internal resolution | 60-75%, upscaled | 75-100% |
| Atmosphere LUTs | Rebuilt on change, aerial perspective 16 slices | 32 slices, light shafts |
| Clouds | Quarter res, 32 steps, 3 light steps, 16-frame history | Quarter res, 96 steps, 6 light steps |
| Shadows | Height-field + 2 cascades at 1024 | Height-field + 4 cascades at 2048, contact shadows |
| Ambient occlusion | Baked horizon only | Baked + GTAO |
| Reflections | Probe only (water gets SSR at half res) | SSR full res + probe |
| Surfaces | 2 layers per pixel, 1K detail maps | 4 layers, 2K detail maps |
| Ground cover | Plant tasks' low setting | High setting |

### Big screens: a pixel budget for the internal size

The internal resolution is a fraction of the output, and the output follows the screen
(device pixel ratio up to 2 on `high`, 1.5 on `low`). So that a Retina, 4K or 5K screen
does not draw several times what a tier is budgeted for, each tier has an internal pixel
budget: its designed output at its highest internal scale (hero 3.69 MP, laptop 1.17 MP).
On a larger output the internal scale is multiplied down so the highest scale lands on the
budget, never under 0.5 per axis; the output stays native and the temporal resolve upscales
further (`resolveInternalSize`, `packages/render/src/frame/hifi-hooks.ts`; decision
`2026-12-10-internal-pixel-budget`; `?flags=no-internal-pixel-cap` turns it off).

### When a tier is too heavy for the machine

Dynamic resolution stays inside a tier. When GPU p40 exceeds 1.5 times budget it predicts
an affordable internal scale from the pixel ratio, otherwise it moves one step. A large cut
that saves under 10% at the floor confirms overload on the next settled window. Above twice
budget, automatic quality can skip a preset; at Low the desktop governor can resize output
directly from that GPU window. Interval-only fallback retains its normal confirmation.

On desktop, once the first automatic reduction of a visit has held for five render windows (about 25 s), smart
quality tries the next level up again, one step at a time, up to where the visit started. If the
try overloads, the lower level comes back and is remembered on this device with its learned Low
output DPR; if it holds, it is kept and nothing is remembered. A slow machine therefore sees one
short failed try on its first visit, and a brief overload does not leave a fast one on a lower
level. The hint expires seven days after it was learned, whatever the output DPR does in
between, and the hardware default is tried again. Explicit URL and player choices take priority;
fixed-scale and benchmark runs ignore the hint.

The page also watches the frame rate itself (task
`lighter-graphics-offer`, decision `2026-12-10-lighter-graphics-offer`): on `high`, about
15 s under 45 frames a second shows a small card that offers the laptop tier. The answer is
remembered, so later visits start where the player chose. A remembered Low skips adapter
refinement but can still learn and reuse a Low output DPR. Before 24 December 2026 (#7541),
automatic downshifts also wrote that answer. Without a saved preset or a learned Low, those
older entries start Low and can try a higher preset after stable render windows.
`apps/web/src/perf-offer/` holds
it; `?flags=no-lighter-graphics-offer` turns it off.

## GPU budget per frame (proposed)

The 8 ms GPU line in 08 is the laptop budget at 1080p output. The hero tier gets 12 ms at
1440p, because the CPU work runs on other threads and the GPU can use more of the 16.6 ms
frame on a faster card. Both are proposals in decision `2026-12-08-hero-gpu-budget`,
changed in `core/budgets.ts` by `contract-render-hifi`.

| Pass | Laptop | Hero |
| --- | --- | --- |
| Prepare (compute) | 0.4 | 0.6 |
| Shadows | 0.6 | 1.2 |
| Sky | 0.5 | 0.6 |
| Prepass | 0.4 | 0.4 |
| Ambient occlusion | 0 | 0.6 |
| Terrain | 1.8 | 2.2 |
| Trees and ground cover | 1.3 | 2.2 |
| Scene copy and reflections | 0.2 | 0.5 |
| Water | 0.6 | 1.2 |
| Atmosphere | 0.4 | 0.5 |
| Clouds | 0.9 | 1.4 |
| Temporal resolve and post | 0.7 | 0.6 |
| Total | 7.8 | 12.0 |

## What the demo measured, and what it did not

- It renders: a polar terrain grid of 0.7 to 2.4 million triangles to 150 km over two
  baked height maps; GPU-scattered trees and rocks in three lists (near, far, shadow)
  with indirect draws; up to 580,000 grass blades from the vertex shader; terrain
  shadows from the height field; two shadow cascades; a physically based flat-slab
  atmosphere; the arch, rim walls and star; volumetric clouds with cloud shadows;
  water with screen-space reflections; bloom, auto exposure and a filmic tone map.
- Its screenshots in the repo were made with software rendering (SwiftShader), so they
  say nothing about speed. Frame times on Paul's computer are the first real numbers;
  the demo's HUD shows GPU time per pass where `timestamp-query` exists.
- Known gaps it does not try to close: TAA (it uses 4x multisampling and accumulates
  frames when the camera is still), baked cloud noise textures, the scanned surface
  library, impostors, GTAO, light shafts, and the terrain level of detail of M1 (it uses
  a camera-centred polar grid, which swims slightly when you move).

## Open points

- **R1.** Hero GPU budget of 12 ms (decision proposed). Recommendation: accept.
- **R2.** Whether to add a top "ultra" tier for high-end cards later. Recommendation: not
  before M2; the hero tier is the design target.
