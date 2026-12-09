# Proof of look

**Question:** can a browser, with WebGPU, reach the visual bar in
`docs/design/33-visual-target.md`: physically based light and air, the arch overhead,
volumetric clouds, a dense forest, grass, shadows and water that reflects the world?

**Answer so far:** yes, as far as software rendering can show. Every technique in
`docs/design/34-rendering-pipeline.md` that this scene implements works in WebGPU in
Chrome, from one folder with no build step. Its speed on real GPUs is not measured yet:
the stills below were rendered with SwiftShader (a CPU), which says nothing about frame
rate. Open it on a real GPU and read the HUD (GPU time per pass where the browser
supports timestamp queries).

## Run it

Serve this folder over `http://localhost` (WebGPU needs a secure context), for example
`npx serve demos/proof-of-look` or `python3 -m http.server` in this folder, then open it
in current Chrome.

- Drag to look, WASD to move, E and Q to go up and down, Shift to go faster, the wheel
  sets speed, H hides the panel.
- **View** picks one of five reference views. **Quality** switches between the laptop
  tier (67% internal resolution, smaller maps, fewer cloud steps and grass) and the hero
  tier.
- With "Wind and water move" off and the camera still, frames are accumulated with
  sub-pixel jitter, so a still image refines (what TAA does in motion in the engine).

URL parameters: `?preset=first-light|into-the-star|high-day|long-dusk|ridge`,
`?q=laptop|hero`, `?cam=x,y,z,yawDeg,pitchDeg`, `?sun=elevationDeg,bearingDeg`,
`?clean` (no panel), `?still=N&offscreen&w=&h=` (headless capture: render N
accumulated frames to a texture and read it back, used for the stills below).

If WebGPU is unavailable, adapter/context initialization fails, or `#view` is missing,
the demo hides the control panel and HUD and shows the message in `#error`
(`aria-live="polite"`). Leaving the page runs `pagehide` teardown (`cancelAnimationFrame`,
`clearTimeout`, `ResizeObserver.disconnect`, `device.destroy()`); restoring from bfcache
(`pageshow` with `persisted`) reloads cleanly.

## What is in it

| Part | File | How |
| --- | --- | --- |
| World function | `src/wgsl-common.js` `terrainFn` | Domain-warped, erosion-like fBm with derivative damping, mountain ranges masked by low-frequency noise; baked by compute into a near map (16 km at 8 m) and a far map (120 km at 59 m) |
| Terrain | `src/wgsl-passes.js` `TERRAIN` | Camera-centred polar grid out to 150 km, normals per pixel from the maps, procedural micro-detail near the camera, the ground rising ahead because the floor is a cylinder |
| Ground materials | `GROUND` | Slope, height and noise blend of banded rock, grass downs with flower drifts, forest floor, sand and wet shore |
| Trees and rocks | `SCATTER`, `PROPS`, `src/meshes.js` | Compute shader scatters per cell, culls to the view and appends to near, far and shadow lists drawn with indirect draws; dome-crowned Redwold trees at two levels of detail; translucent foliage |
| Grass | `GRASS` | Up to 580,000 blades generated in the vertex shader from a hash of their cell, with wind and flowering stems |
| Shadows | `MAP_SHADOW`, `PROPS_SHADOW` | Terrain self-shadowing marched over the maps towards the star; two shadow cascades for trees and rocks; cloud shadows |
| Sky light | `AMBIENT` | Sky irradiance integrated from the same atmosphere and arch, every frame |
| Atmosphere | `atmosphere()` | Rayleigh, Mie and ozone in a flat slab of air, single scattering plus a multiple-scattering term, applied to sky and to every pixel's distance |
| The ring | `ringHit()`, `beyondRadiance()` | Analytic ray against the ring cylinder and rim walls; the arch lit by the star with its own thin air; star disc with limb darkening |
| Clouds | `marchClouds()` | Volumetric cumulus layer, Beer and powder terms, two-lobe phase with multiple-scattering octaves, composited with the air in front and behind |
| Water | `fsWater`, `reflection()` | Depth absorption, shore foam, sun glitter; screen-space reflections falling back to the sky and arch |
| Post | `POST` | Frame accumulation when still, six-level bloom, automatic exposure from the sky and star light, ACES-fitted tone map, grade, vignette, grain |

The ring is a tuned ring (01): radius 100,000 km, width 20,000 km, rim walls 1,000 km,
orbital day and night. The province is a Redwold edge blending into Bloom downs (15).

## Stills

In `stills/` (first light, into the star, from above the shore), rendered headless with
SwiftShader at 430 × 240 internal resolution (laptop tier) with only four accumulated
frames, so
they are softer and noisier than the real thing. Regenerate them with `capture.cjs`
(usage at its top).

## What it does not do (see 34, "What the demo measured")

TAA (it uses 4x MSAA plus still-frame accumulation), baked 3D cloud noise, the scanned
surface library, impostors, GTAO, light shafts, CDLOD terrain (the polar grid swims a
little as you move), river and sea water (35). It evaluates noise directly in shaders
where the engine would bake it, so it is slower than it needs to be.

## Lessons for the engine

- Presenting a WebGPU canvas does not work in headless Chromium with SwiftShader: the
  device is lost on the first frame. Render to a texture and read it back instead
  (`?offscreen`). The `render-core` browser tests should do the same.
- A half-precision distance buffer is fine for haze but not for reflections: water must
  rebuild its surface point from the plane, or reflections sparkle.
- Wave normals need octaves that fade out before they shrink below a pixel, or far water
  shimmers instead of mirroring.
- The arch, lit by a high star while the ground is at golden hour, is physically several
  times brighter than the ground. It needs a named brightness dial (34).
- Clouds over 0.4 coverage hide the arch; the weather function should keep clear skies
  common where the arch is the point of the view.
