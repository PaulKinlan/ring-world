---
id: cylinder-light-sources-shader
title: "Closed cylinders lit by their own light sources in the sky passes"
milestone: M6
wave: 6
package: packages/render
owns:
  - packages/render/src/sky/cylinder-sources.ts
  - packages/render/src/sky/cylinder-sources.test.ts
  - packages/render/src/sky/cylinder-sources.browser.test.ts
  - packages/render/src/sky/cylinder-sources-wgsl.browser.test.ts
  - packages/render/src/sky/pass.ts           # packing, pipeline variants, render-flags hook only
  - packages/render/src/sky/sky.wgsl          # SKY_CYL_SOURCES branch, lamp line and the window band's mirror state only
  - packages/render/src/sky/oneill.ts         # cylinderDayClock phase units and evalOneillWindowBand's mirror state only
  - packages/render/src/sky/oneill.test.ts    # cylinderDayClock tests only
  - packages/render/src/atmosphere-hifi/hifi-sky-pass.ts   # as sky/pass.ts
  - packages/render/src/atmosphere-hifi/hifi-sky.wgsl      # HSKY_CYL_SOURCES branch, lamp line and the window band's mirror state only
  - packages/render/src/frame/renderer.ts     # additive setRenderFlags hook only
  - packages/render/src/index.ts              # additive exports only
  - apps/web/src/flags/cylinder-light-sources.ts
  - apps/web/src/flags/cylinder-light-sources.test.ts
  - README.md                                 # generated flags table row only
  - tools/bench/gpu-checks/cylinder-light-sources-shader.ts
  - packages/light/src/constants.ts                          # LIGHT_KIND_CYLINDER_SOURCES only
  - packages/light/src/index.ts                              # additive exports only
  - packages/light/src/cylinder-sources/cylinder-sources.ts  # windowMirrorStateInto, windowBeamCoverage, cylinderSourceDayFraction
  - packages/light/src/cylinder-sources/index.ts
  - packages/light/src/cylinder-sources/frame-light.ts
  - packages/light/src/cylinder-sources/frame-light.test.ts
  - packages/light/src/shader/cylinder-sources-wgsl.ts
  - packages/light/src/shader/light-wgsl.ts                  # kind-3 branch only
  - packages/light/src/shader/light-mirror.ts                # kind-3 branch only
  - packages/render/src/sky/light-compat.ts                  # cylinderSourcesLightFill, frameLightUniforms, the frameLightAtInto re-export
  - packages/render/src/sky/light-compat.test.ts
  - packages/render/src/worker.ts                            # lightFill selection only
  - packages/render/src/shadows/pass.ts                      # setRenderFlags and the default parts' star only
  - packages/render/src/shadows/star.ts                      # frameStarAt only
  - packages/render/src/shadows/cascade-part.ts              # doc comment on the default star only
  - packages/render/src/atmosphere/atmosphere.wgsl           # kind guard on the specialised branches only
  # The remaining passes that sampled the scheme themselves (log 2026-12-11-cylinder-light-sources-remaining-passes).
  # These files belong to other tasks' owns lists; the change in each is only the frame light selection.
  - packages/render/src/airglow-limb/model.ts
  - packages/render/src/airglow-limb/pass.test.ts
  - packages/render/src/airglow-limb/pass.ts
  - packages/render/src/alpine-spindrift/pass.test.ts
  - packages/render/src/alpine-spindrift/pass.ts
  - packages/render/src/alpine-spindrift/placement.ts
  - packages/render/src/anticrepuscular-rays/model.ts
  - packages/render/src/anticrepuscular-rays/pass.test.ts
  - packages/render/src/anticrepuscular-rays/pass.ts
  - packages/render/src/arch-earthshine/model.ts
  - packages/render/src/arch-earthshine/pass.test.ts
  - packages/render/src/arch-earthshine/pass.ts
  - packages/render/src/atmosphere-hifi/froxel.wgsl          # multiple-scatter scale only
  - packages/render/src/atmosphere-hifi/lifecycle.test.ts    # scheme argument at call sites only
  - packages/render/src/atmosphere-hifi/lut-shaders.ts       # HIFI_MULTI_SCATTER_SCALE_WGSL only
  - packages/render/src/atmosphere-hifi/pass.ts              # setRenderFlags, flag to the packers, froxel shader prelude only
  - packages/render/src/atmosphere-hifi/skylight.test.ts     # scheme argument at call sites only
  - packages/render/src/atmosphere-hifi/skylight.ts          # frame light at the arch hit only
  - packages/render/src/atmosphere-hifi/uniforms.test.ts
  - packages/render/src/atmosphere-hifi/uniforms.ts          # frame light selection only
  - packages/render/src/atmosphere/lut.ts
  - packages/render/src/atmosphere/pass.ts                   # frame light, setRenderFlags only
  - packages/render/src/axial-beams/model.ts
  - packages/render/src/axial-beams/pass.test.ts
  - packages/render/src/axial-beams/pass.ts
  - packages/render/src/banner-clouds/pass.ts
  - packages/render/src/blossom-drift/pass.ts
  - packages/render/src/brash-ice/pass.ts
  - packages/render/src/builders-gate/model.ts
  - packages/render/src/builders-gate/pass.test.ts
  - packages/render/src/builders-gate/pass.ts
  - packages/render/src/caldera-glow/pass.test.ts
  - packages/render/src/caldera-glow/pass.ts
  - packages/render/src/caldera-glow/placement.ts
  - packages/render/src/canopy-mist/pass.ts
  - packages/render/src/canopy-spores/pass.test.ts
  - packages/render/src/canopy-spores/pass.ts
  - packages/render/src/canopy-spores/placement.ts
  - packages/render/src/canopy-spores/wasm/canopy-spores.test.ts
  - packages/render/src/canyon-shimmer/pass.test.ts
  - packages/render/src/canyon-shimmer/pass.ts
  - packages/render/src/canyon-shimmer/placement.ts
  - packages/render/src/canyon-shimmer/wasm/canyon-shimmer.test.ts
  - packages/render/src/canyon-swifts/pass.ts
  - packages/render/src/caves-lighting/pass.ts
  - packages/render/src/circumzenithal-arc/model.ts
  - packages/render/src/circumzenithal-arc/pass.test.ts
  - packages/render/src/circumzenithal-arc/pass.ts
  - packages/render/src/cirrus-wisps/model.ts
  - packages/render/src/cirrus-wisps/pass.test.ts
  - packages/render/src/cirrus-wisps/pass.ts
  - packages/render/src/cliff-spray/pass.ts
  - packages/render/src/cloud-glories/model.ts
  - packages/render/src/cloud-glories/pass.test.ts
  - packages/render/src/cloud-glories/pass.ts
  - packages/render/src/cloud-glory/model.ts
  - packages/render/src/cloud-glory/pass.test.ts
  - packages/render/src/cloud-glory/pass.ts
  - packages/render/src/cloud-lightning/pass.test.ts
  - packages/render/src/cloud-lightning/pass.ts
  - packages/render/src/cloud-lightning/placement.ts
  - packages/render/src/cloud-virga/pass.ts
  - packages/render/src/clouds/pass.ts
  - packages/render/src/clouds/cylinder-sources-night.browser.test.ts   # clouds dark at the sources' night (log 2026-12-11-cylinder-light-sources-night-direction)
  - packages/render/src/coastal-surf/pass.test.ts
  - packages/render/src/coastal-surf/pass.ts
  - packages/render/src/coastal-surf/placement.ts
  - packages/render/src/craft-boost-gates/pass.ts
  - packages/render/src/cylinder-cityglow/model.ts
  - packages/render/src/cylinder-cityglow/pass.test.ts
  - packages/render/src/cylinder-cityglow/pass.ts
  - packages/render/src/diamond-dust/pass.test.ts
  - packages/render/src/diamond-dust/pass.ts
  - packages/render/src/diamond-dust/placement.ts
  - packages/render/src/dune-saltation/pass.test.ts
  - packages/render/src/dune-saltation/pass.ts
  - packages/render/src/dune-saltation/placement.ts
  - packages/render/src/eclipse-corona/model.ts
  - packages/render/src/eclipse-corona/pass.test.ts
  - packages/render/src/eclipse-corona/pass.ts
  - packages/render/src/ecology/pass.ts
  - packages/render/src/endcap-veil/model.ts
  - packages/render/src/endcap-veil/pass.test.ts
  - packages/render/src/endcap-veil/pass.ts
  - packages/render/src/fog-bow/model.ts
  - packages/render/src/fog-bow/pass.test.ts
  - packages/render/src/fog-bow/pass.ts
  - packages/render/src/galactic-band/pass.ts
  - packages/render/src/galactic-rift/model.ts
  - packages/render/src/galactic-rift/pass.test.ts
  - packages/render/src/galactic-rift/pass.ts
  - packages/render/src/gegenschein/model.ts
  - packages/render/src/gegenschein/pass.test.ts
  - packages/render/src/gegenschein/pass.ts
  - packages/render/src/glacier-calving/pass.ts
  - packages/render/src/gorge-spraybows/pass.ts
  - packages/render/src/green-flash/model.ts
  - packages/render/src/green-flash/pass.test.ts
  - packages/render/src/green-flash/pass.ts
  - packages/render/src/habitat-lights/pass.ts
  - packages/render/src/halo-sundogs/pass.ts
  - packages/render/src/ice-halo/model.ts
  - packages/render/src/ice-halo/pass.test.ts
  - packages/render/src/ice-halo/pass.ts
  - packages/render/src/iceberg-drift/pass.ts
  - packages/render/src/inscriptions/pass.ts
  - packages/render/src/kelp-forest/pass.ts
  - packages/render/src/lagoon-manta/pass.ts
  - packages/render/src/lagoon-shafts/pass.ts
  - packages/render/src/lagoon-turtles/pass.ts
  - packages/render/src/langmuir-foam/pass.ts
  - packages/render/src/lenticular-caps/pass.test.ts
  - packages/render/src/lenticular-caps/pass.ts
  - packages/render/src/lenticular-caps/placement.ts
  - packages/render/src/lunar-moonbow/model.ts
  - packages/render/src/lunar-moonbow/pass.test.ts
  - packages/render/src/lunar-moonbow/pass.ts
  - packages/render/src/meadow-butterflies/pass.ts
  - packages/render/src/meadow-fireflies/pass.ts
  - packages/render/src/micro-life/pass.ts
  - packages/render/src/migration-flocks/pass.ts
  - packages/render/src/nacreous-clouds/model.ts
  - packages/render/src/nacreous-clouds/pass.test.ts
  - packages/render/src/nacreous-clouds/pass.ts
  - packages/render/src/noctilucent-clouds/pass.ts
  - packages/render/src/noctilucent/model.ts
  - packages/render/src/noctilucent/pass.test.ts
  - packages/render/src/noctilucent/pass.ts
  - packages/render/src/ocean-albatross/pass.ts
  - packages/render/src/ocean-dolphins/pass.ts
  - packages/render/src/ocean-spouts/pass.ts
  - packages/render/src/oneill-mirror-glint/model.ts
  - packages/render/src/oneill-mirror-glint/pass.test.ts
  - packages/render/src/oneill-mirror-glint/pass.ts
  - packages/render/src/orbital-relays/model.ts
  - packages/render/src/orbital-relays/pass.test.ts
  - packages/render/src/orbital-relays/pass.ts
  - packages/render/src/parhelic-circle/model.ts
  - packages/render/src/parhelic-circle/pass.test.ts
  - packages/render/src/parhelic-circle/pass.ts
  - packages/render/src/reef-jellyfish/pass.ts
  - packages/render/src/reef-shoals/pass.ts
  - packages/render/src/reflections/pass.ts
  - packages/render/src/rim-launch-plumes/model.ts
  - packages/render/src/rim-launch-plumes/pass.test.ts
  - packages/render/src/rim-launch-plumes/pass.ts
  - packages/render/src/rim-meteors/pass.ts
  - packages/render/src/rim-wall-plumes/pass.ts
  - packages/render/src/river-dragonflies/pass.ts
  - packages/render/src/river-rapids/pass.ts
  - packages/render/src/salt-mirage/pass.ts
  - packages/render/src/sand-devils/pass.ts
  - packages/render/src/sea-phosphor/pass.ts
  - packages/render/src/sea-smoke/pass.ts
  - packages/render/src/shadow-squares/pass.ts
  - packages/render/src/shelter-hearth/pass.ts
  - packages/render/src/shore-glow/pass.ts
  - packages/render/src/signal-cairns/pass.ts
  - packages/render/src/sky-delighters/pass.ts
  - packages/render/src/sky-flocks/pass.ts
  - packages/render/src/sky-living-artefact/pass.browser.test.ts
  - packages/render/src/sky-living-artefact/pass.ts
  - packages/render/src/sky-living-artefact/schedule.test.ts
  - packages/render/src/sky-living-artefact/schedule.ts      # frameLightAtInto and its flag parameter only
  - packages/render/src/sky-living-artefact/workbench.ts
  - packages/render/src/sky-rainbow/model.ts
  - packages/render/src/sky-rainbow/pass.test.ts
  - packages/render/src/sky-rainbow/pass.ts
  - packages/render/src/sky/frame-light-callers.test.ts
  - packages/render/src/snow-squalls/pass.test.ts
  - packages/render/src/snow-squalls/pass.ts
  - packages/render/src/snow-squalls/placement.ts
  - packages/render/src/solar-corona/model.ts
  - packages/render/src/solar-corona/pass.test.ts
  - packages/render/src/solar-corona/pass.ts
  - packages/render/src/space-tethers/pass.ts
  - packages/render/src/subsun-glint/model.ts
  - packages/render/src/subsun-glint/pass.test.ts
  - packages/render/src/subsun-glint/pass.ts
  - packages/render/src/subsun-glitter/model.ts
  - packages/render/src/subsun-glitter/pass.test.ts
  - packages/render/src/subsun-glitter/pass.ts
  - packages/render/src/summit-alpenglow/pass.test.ts
  - packages/render/src/summit-alpenglow/pass.ts
  - packages/render/src/summit-alpenglow/placement.ts
  - packages/render/src/sun-glitter/pass.test.ts
  - packages/render/src/sun-glitter/pass.ts
  - packages/render/src/sun-glitter/placement.ts
  - packages/render/src/sun-pillars/model.ts
  - packages/render/src/sun-pillars/pass.test.ts
  - packages/render/src/sun-pillars/pass.ts
  - packages/render/src/sun-shafts/model.ts
  - packages/render/src/sun-shafts/pass.test.ts
  - packages/render/src/sun-shafts/pass.ts
  - packages/render/src/tangent-halo/model.ts
  - packages/render/src/tangent-halo/pass.test.ts
  - packages/render/src/tangent-halo/pass.ts
  - packages/render/src/thermal-eagles/pass.ts
  - packages/render/src/thermal-plumes/pass.ts
  - packages/render/src/twilight-arch/model.ts
  - packages/render/src/twilight-arch/pass.test.ts
  - packages/render/src/twilight-arch/pass.ts
  - packages/render/src/upper-sprites/model.ts
  - packages/render/src/upper-sprites/pass.test.ts
  - packages/render/src/upper-sprites/pass.ts
  - packages/render/src/valley-inversion/pass.ts
  - packages/render/src/valley-mist/pass.ts
  - packages/render/src/volcanic-embers/pass.test.ts
  - packages/render/src/volcanic-embers/pass.ts
  - packages/render/src/volcanic-embers/placement.ts
  - packages/render/src/water-caustics/pass.test.ts
  - packages/render/src/water-caustics/pass.ts
  - packages/render/src/water-caustics/placement.ts
  - packages/render/src/waterfalls/pass.ts
  - packages/render/src/weather-terminator/config.test.ts
  - packages/render/src/weather-terminator/config.ts         # frameLightAtInto and its flag parameter only
  - packages/render/src/weather-terminator/pass.ts
  - packages/render/src/weather-terminator/workbench.ts
  - packages/render/src/weather/model.ts
  - packages/render/src/weather/pass.ts
  - packages/render/src/weather/weather.test.ts
  - packages/render/src/wind-ribbons/pass.ts
  - packages/render/src/wingtip-trails/pass.ts
  - packages/render/src/zodiacal-band/model.ts
  - packages/render/src/zodiacal-band/pass.test.ts
  - packages/render/src/zodiacal-band/pass.ts
  # The main-thread models that feed render passes through a bridge (log 2026-12-11-cylinder-light-sources-web-effects).
  # These files belong to other tasks' owns lists; the change in each is only the frame light selection and its flag argument.
  - apps/web/src/flags/cylinder-light-sources-web-effects.test.ts
  - apps/web/src/flags/cylinder-light-sources-web-callers.test.ts
  - apps/web/src/arch-sunbeams/rays.ts
  - apps/web/src/arch-sunbeams/boot.ts
  - apps/web/src/arch-sunbeams/sunbeams.test.ts
  - apps/web/src/meteor-shower/radiant.ts
  - apps/web/src/meteor-shower/boot.ts
  - apps/web/src/meteor-shower/meteors.test.ts
  - apps/web/src/rim-aurora/activity.ts
  - apps/web/src/rim-aurora/boot.ts
  - apps/web/src/rim-aurora/aurora.test.ts
  - apps/web/src/starwell-beams/shafts.ts
  - apps/web/src/starwell-beams/boot.ts
  - apps/web/src/starwell-beams/beams.test.ts
  # The transit-ride shadow flicker, sampled in @arcward/sim and sent to the transit-ride pass (log 2026-12-11-cylinder-light-sources-transit-flicker).
  # The transit files belong to other tasks' owns lists; the change in each is only the frame light selection and its flag argument.
  - packages/sim/src/frame-light-callers.test.ts
  - packages/sim/src/transit/cylinder-light-sources.test.ts
  - packages/sim/src/transit/kinematics.ts
  - packages/sim/src/transit/state.ts
  - packages/sim/src/transit/transit.test.ts
  - apps/web/src/transit/boot.ts
  # These belong to bench-harness and sim-core; the change lets a benchmark path run in a habitat swapped in after boot (the GPU check's cylinder scenes).
  - apps/web/src/bench/harness.ts       # restart the path on a live ring swap only
  - apps/web/src/bench/collect.ts       # discardSamples only
  - apps/web/src/bench/bench.test.ts    # ring swap test only
  - packages/sim/src/worker.ts          # keep a path through the deferred ground placement only
  - packages/sim/src/worker.test.ts     # deferred placement path test only
depends_on: [contract-cylinder-light-sources]
critical_path: false
size: M
design: [02-star-and-day-night.md, 33-visual-target.md, 34-rendering-pipeline.md, 36-oneill-cylinders.md]
---

## Goal

Every ring and cylinder scenario is lit in the render path by its own physical sources (decisions `2026-12-10-cylinder-light-sources` and `2026-12-11-cylinder-light-scenario-sources`), behind `?flags=cylinder-light-sources`, with a hero and a laptop setting. The open ring keeps its light scheme. Island Three, the three-strip preset and the topopolis (continuous land) are lit by an axial lamp; the banded Island Three by the star through its window strips via mirrors. Both sky passes take part: `HifiSkyPass` (the default page, `atmo-hifi`) and the M1 `SkyPass` (`?flags=no-atmo-hifi`).

## Consumes

- `RingSpec.lightSources`, `CylinderLightSource`, `SunThroughWindows`, `AxialLine` from `@arcward/core`.
- `windowMirrorStateInto`, `sunThroughWindowsIrradiance`, `axialLineIrradiance`, `cylinderSourcesLightInto`, `cylinderSourcesUniforms`, `packCylinderSourceRows` and `cylinderSourcesWgsl` from `@arcward/light`.
- `buildOneillCylinderRingSpec`, `cylinderDayClock` and `isCappedCylinder` from `packages/render/src/sky/oneill.ts`.

## Produces

- `packages/render/src/sky/cylinder-sources.ts`: `CYLINDER_LIGHT_SOURCES_FLAG` and `hasCylinderLightSources` (re-exported from `@arcward/light`), `packCylinderSourceUniforms(sources, radiusM, timeS, out, offset)` (three `vec4` rows, at most one window and one lamp source), `cylinderSkyLightAt(...)` (the CPU mapping), `cylinderSourcesModeFor(enabled, ring, quality)` and `CYLINDER_SOURCES_SKY_WGSL` (`cylSkySurfaceLight`, `cylLampLevel`, `cylLampTube`).
- Pipeline override `SKY_CYL_SOURCES` in `sky.wgsl` and `HSKY_CYL_SOURCES` in `hifi-sky.wgsl`: `0` the ring's scheme, `1` hero, `2` laptop.
- `Renderer` calls `setRenderFlags(flags)` on any mounted pass that has it.
- Page flag `cylinder-light-sources` (`apps/web/src/flags/cylinder-light-sources.ts`), off by default, and `cylinderLightSourcesOn(app)` for main-thread models that feed render passes; `frameLightAtInto` exported from `@arcward/render`.
- The CPU selection in `@arcward/light` (`cylinder-sources/frame-light.ts`), so `@arcward/sim` reaches it: `CYLINDER_LIGHT_SOURCES_FLAG`, `hasCylinderLightSources`, `frameLightAtInto` and `frameDayFractionAt` (the local day fraction on the same light), with `cylinderSourceDayFraction` in `cylinder-sources.ts`; render re-exports the first three. `sampleShadowFlickerInto` in `@arcward/sim` takes a `cylinderSources` argument (the sim world's flag in `stepTransit`, `cylinderLightSourcesOn(app)` in the transit boot).
- The shared frame light from the sources (decision `2026-12-11-cylinder-light-sources-in-the-frame-light`): `cylinderSourcesLightInto`, `cylinderSourcesUniforms` and light block kind `LIGHT_KIND_CYLINDER_SOURCES` in `@arcward/light`; `cylinderSourcesLightFill` in `packages/render/src/sky/light-compat.ts`, chosen by the render worker under the flag, beside a re-export of `frameLightAtInto`; `ShadowsPass.setRenderFlags` and `frameStarAt` for the shadow star; `frameLightUniforms` and `setRenderFlags` on every pass that samples the light itself, including the hifi atmosphere's prepare pass and lookup tables (`HIFI_MULTI_SCATTER_SCALE_WGSL`) and the M1 atmosphere.

## Steps

1. Tests first: packing layout, the cap and its `obs.error`, mode selection by flag, ring and quality, and the CPU mapping against the light package's model (`cylinder-sources.test.ts`); `cylinderDayClock` reading the scheme phase in radians (`oneill.test.ts`).
2. Pack the sources into both sky passes' uniforms after the existing rows; scheme-lit pipelines upload the same bytes as before.
3. Branch the surface light of both shaders on the override; draw the axial lamp as a line on the spin axis; override the camera-local light on the CPU from the same mapping.
4. Hand the flag to the passes through the Renderer; register the page flag.
5. Parity: the packed-uniform path in WGSL against `cylinderSkyLightAt`, both tiers (`cylinder-sources-wgsl.browser.test.ts`).
6. The real-GPU check definition.

## Definition of done

- With the flag off, or on an open ring, every sky output is bit-identical (`src/sky/__golden__` unchanged, `cylinder-sources.browser.test.ts` compares frames exactly).
- With the flag on, the banded preset's arch follows its mirrors (day differs from the scheme, night is dark) and the lamp presets follow the lamp cycle, in both sky passes; hero and laptop agree within the parity tolerance.
- Laptop tier: constant per-pixel work for the window strips (nearest landing patch); hero tier: the strip loop. Sky row budget from design 34: 0.5 ms laptop, 0.6 ms hero.
- With the flag on, the shared frame light of a closed cylinder comes from its sources (`light-compat.test.ts`, `frame-light.test.ts`): a flat floor receives exactly the model's irradiance while the sources are lit, window light is zero at night and the light direction is below the horizon there (straight down when every source is dark), and with the flag off or no sources `cylinderSourcesLightFill` writes the same frame uniform bytes as `skyLightFill`.
- With the flag on and an axial lamp, neither sky pass draws the scheme's own source beside the lamp line.
- `pnpm check` passes.

## Needs a real GPU

The agent's own checks are the tests, the software-rendered goldens and parity kernels, and CPU time; numbers from software rendering are never reported as performance. The items below run with `pnpm bench --gpu-check cylinder-light-sources-shader` on Paul's computer, results committed to the pull request, which carries the `needs-gpu-check` label until then (decision `2026-12-08-rr4-real-gpu-checks`):

Full-resolution before and after screenshots (flag off, flag on) of the open ring's reference views and of the axis-line base ring at day, dusk and night, and of Island Three, banded Island Three, the three-strip preset and the topopolis at day, dusk and night, including ground views (terrain, trees, water under the frame light from the sources); sky pass GPU time (`gpu.hifi-sky`, and `gpu.sky` with `?flags=no-atmo-hifi`) on the hero and laptop tiers with the flag on.

## Out of scope

- The main-thread page features in `apps/web/src` whose result is not drawn by the renderer (HUD, audio, DOM and SVG overlays, the UI scrim, the non-WebGPU fallback), and the `@arcward/sim` samplers that feed gameplay rather than a render pass (fauna behaviour, survival exposure, thermals, the terminator microclimate, agent observation), still follow the ring's scheme. Every render pass asks the frame light (`frameLightAtInto`, `frameLightUniforms`) with the flag, and so do the main-thread models that feed render passes through a bridge (arch-sunbeams, starwell-beams, rim-aurora, meteor-shower; rim-lightning skips closed cylinders). So does the transit-ride shadow flicker (`sampleShadowFlickerInto` in `@arcward/sim`). `packages/render/src/sky/frame-light-callers.test.ts`, `apps/web/src/flags/cylinder-light-sources-web-callers.test.ts` and `packages/sim/src/frame-light-callers.test.ts` list the files that call the scheme directly and why (logs `2026-12-11-cylinder-light-sources-remaining-passes`, `2026-12-11-cylinder-light-sources-web-effects`, `2026-12-11-cylinder-light-sources-transit-flicker`).
- The star disc of an orbital or squares base ring is still drawn from the scheme. (Inside a cylinder lit by its own sources, an axial lamp or window strips, the scheme's Scheme C source, the axis-line hoop or track sun, is no longer drawn.)
- Separate lamps for the three strips of the three-strip preset (decision `2026-12-11-cylinder-light-scenario-sources`).
