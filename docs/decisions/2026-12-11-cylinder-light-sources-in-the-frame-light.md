# 2026-12-11. A cylinder's light sources in the shared frame light

- Status: accepted
- Date: 2026-12-11
- Decided by: Paul (card in thread "Finish O'Neill cylinder worlds", 2026-12-14 00:18 UTC: "Accept all four"); proposed by Claude

## Context

Decision `2026-12-11-cylinder-light-sources-in-the-sky-passes` lights a closed cylinder's arch, end caps and lamp line from `RingSpec.lightSources` behind `?flags=cylinder-light-sources`, but every other lit pass (terrain, trees, water, ground cover, shadows, and every shader that evaluates `frame.light` with `lightSampleAtVec4x4`) still takes the shared frame light, which `@arcward/light` fills from the ring's `light` scheme. The ground near the camera then follows the base ring's scheme while the arch above follows the mirrors or the lamp. The sky passes also drew the scheme's own source (the axis-line hoop) beside the lamp line.

## Decision

- **One code path in `@arcward/light`:** `cylinderSourcesLightInto(sources, radiusM, sNorm, timeS, out)` (a `LightSample` per floor point) and `cylinderSourcesUniforms(sources, radiusM, timeS, out)` (the 16-float light block), both allocation-free, with a WGSL twin (`cylSourcesLight` in `cylinderSourcesWgsl`) and a CPU twin of the packed block (`sampleCylinderSourcesBlock`). The sky passes' own mapping (`cylinderSkyLightAt`, `cylSkySurfaceLight`) now calls the same functions and adds only its dusk warmth.
- **`lightAtInto` and `lightUniforms` are unchanged:** they never read `lightSources`. A caller selects the source path explicitly, so a ring without sources, or the flag off, gives the same bytes as before.
- **A fourth light block kind, `LIGHT_KIND_CYLINDER_SOURCES = 3`,** in the existing 16 floats: row 0 `[3, 0, 0, night floor]`, rows 1 to 3 the window, lamp and clock rows the sky passes already pack. No `packages/core` change. `lightSampleAtVec4x4` reads it with the nearest landing patch in closed form (equal to the strip loop, since landing patches never overlap). Row 0's `y` is 0, so the sky passes, which read the block as their own scheme only when `light[0].y > 0`, keep drawing the star from their fallback block; the M1 atmosphere's scheme-specialised branches read it only when the kind matches.
- **`LightSample` fields keep their meaning:** `sunVisible` is the visibility of the light (landing-patch coverage times how open the mirrors are, or the lamp level), not irradiance, because every lit pass multiplies it by `dot(N, sunDir)`. A flat floor therefore receives exactly the model's irradiance (`sunThroughWindowsIrradiance` includes `cos(tilt)`). The window beam comes from `(-sin tilt, 0, cos tilt)` (the chord from the lit window, landing at `phi + pi - 2 tilt`); the lamp from overhead. The sky passes used irradiance as visibility and so counted `cos(tilt)` twice; they now use the same visibility.
- **Colour:** `sunColor` keeps the star's colour and angular radius for window light (flat mirrors are taken as spectrally neutral and show the star at its own size), and uses `AXIAL_LAMP_RGB` (a near-neutral white, the colour the lamp line already reached at full output) and the lamp line's half-width `CYLINDER_LAMP_TUBE_RADIUS` for lamp light. The lamp line in both sky passes is drawn in the same colour.
- **Selection:** the render worker picks `cylinderSourcesLightFill` for the frame's `lightFill` when `?flags=cylinder-light-sources` is on; it falls through to `skyLightFill` on any ring that is not a closed cylinder with sources (`hasCylinderLightSources`, the predicate the sky passes use). `ShadowsPass` takes the flag through `setRenderFlags` and casts from `frameStarAt`, the same selection, so shadows line up with `frame.sunDir`.
- **No second source:** with the flag on and an axial lamp present, both sky passes skip the scheme's Scheme C source (the axis-line hoop or the track sun). The star disc of an orbital or squares base ring is still drawn, as before.

## Consequences

- Terrain, trees, water, ground cover, contact and cascaded shadows, decals, inscriptions, waterfalls and the M1 atmosphere's far shell follow the sources inside a cylinder with the flag on.
- Every pass that samples the light itself asks `frameLightAtInto` or `frameLightUniforms` with the flag, which each pass takes through `setRenderFlags` (log `2026-12-11-cylinder-light-sources-remaining-passes`). Inside the hifi atmosphere the multiple-scattering table carries only the light's elevation, so under the sources its sampled value is scaled by the camera's `skyLight`; under the scheme the scale is exactly 1. Arch optics never draws on a closed cylinder and keeps the scheme.
- `lightWgsl` now carries the cylinder source functions, so every shader that includes it compiles a little more code; the kind-3 branch is a uniform branch never taken with the flag off.
- Not chosen: a new `packages/core` contract field (the 16 floats suffice); evaluating the strip loop in the shared block (constant-cost closed form gives the same value); keeping the sky's irradiance-as-visibility mapping (double-counts the incidence cosine wherever a pass shades with `dot(N, L)`).
