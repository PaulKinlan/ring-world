# 04. Rendering approach

This section says how the picture can be drawn at all. It is a plan to be tested by the
step 3 prototype, not a finished renderer design.

## The three problems

1. **Numbers too big for the GPU.** A great ring's circumference is about 10^12 metres.
   GPUs work in 32-bit floats, which hold about 7 digits. Position a vertex in ring
   coordinates and it jitters by tens of kilometres.
2. **Depth range.** The scene holds a pebble at 10 cm and an arch at 300 million km.
3. **The arch must be the real world**, not a painted backdrop.

## Coordinates

- **Ring coordinates** are the truth: `s` (distance round the ring), `u` (distance
  across, from the centre line) and `h` (height above the floor). Held in 64-bit
  floats on the CPU, which resolve about 0.1 mm even at great ring size.
- For storage and networking, positions are an integer chunk address plus a small
  local offset.
- **Rendering is camera-relative.** Everything sent to the GPU is an offset from the
  camera, computed in 64-bit and then cut down to 32-bit. Nearby things are precise.
- Up to a few hundred kilometres the ring is drawn as a flat plane with a small
  curvature correction in the vertex shader. Beyond that it is drawn analytically.

## Three layers, drawn far to near

| Layer | Range | How |
| --- | --- | --- |
| **Sky** | Star, shadow plates, the arch, other stars | One full-screen pass. For each pixel, intersect the view ray with the ring cylinder and with the plates, then evaluate the low-detail world function for colour, cloud and day or night at the hit point. No geometry. |
| **Far terrain** | A few km to the haze limit | Coarse quadtree tiles of the height field with heavy atmospheric fade. Blends into the sky layer so there is no seam where geometry ends. |
| **Near terrain** | Underfoot to a few km | Quadtree level of detail (CDLOD or clipmap style), tiles generated in workers, detail materials, vegetation instancing. |

Depth uses reversed Z with a 32-bit float buffer, which handles near and far terrain in
one pass. The sky layer needs no depth at all.

## Atmosphere

Standard planet sky models assume a sphere. Here the air is a flat slab over a floor
that curves upward far away. Plan:

- Near field: treat the air as a flat slab. Precomputed scattering tables in the style
  of Hillaire's method adapt to this directly.
- The arch: a thin analytic blue limb and haze term per pixel in the sky pass.
- Shadow plates dim the sky light as well as the direct light, with a soft penumbra, so
  dusk feels like an eclipse.
- Aerial perspective is the main tool for conveying distance, and the main art
  direction dial (see 01, atmosphere).

## What makes it feel big

Noted here so the prototype tests them on purpose:

- Continuous detail from footstep to arch with no visible layer boundary.
- Cloud shadows and the day and night terminator moving on distant land.
- Things of known size at many distances: trees, towers, mountains, storm systems.
- Being able to point at a spot on the arch, and be told how far it is.

## Performance targets (proposed)

- 60 frames per second at 1080p on a mid-range laptop GPU, with quality settings that
  scale up for desktop cards.
- Terrain generation never blocks the frame: all generation happens in workers.
- First view in under 5 seconds on a good connection.

## Engine

Whether to build on Three.js (WebGPU renderer), Babylon.js, or a small custom WebGPU
renderer is open decision D5. The sky and terrain layers are custom shaders in any case.
