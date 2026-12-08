---
id: render-atmosphere-hifi
title: "Full atmosphere: multiple scattering, froxel haze, light shafts and sky light"
milestone: M1.5
wave: 6
package: packages/render
owns:
  - packages/render/src/atmosphere-hifi/**
  - packages/render/workbench/atmosphere-hifi.html
  - tools/bench/gpu-checks/render-atmosphere-hifi.ts
depends_on: [contract-render-hifi, render-atmosphere, render-sky]
critical_path: false
size: L
design: [33-visual-target.md, 34-rendering-pipeline.md, 01-physics-and-scale.md, 02-star-and-day-night.md, 23-weather-atmosphere-water.md]
---

## Goal

Light and air from one model (34 principle 1): Hillaire-style tables for the flat slab of air, including multiple scattering, an aerial-perspective volume, light shafts at the hero tier, and the sky light that every surface uses as ambient.

## Consumes

M1's sky and atmosphere passes and their shared WGSL; `RingSpec` atmosphere fields; frame uniforms (star, art dials); `shadowAt` from `render-shadows` when present (light shafts).

## Produces

- `atmosphere-hifi/luts.ts` + WGSL (order 20): transmittance, multiple-scattering and
  sky-view tables for the slab, rebuilt when the star, ring or weather changes; an
  aerial-perspective froxel volume (16 or 32 slices) per frame.
- `atmosphere-hifi/skylight.ts`: sky irradiance for surfaces, integrated from the
  sky-view table including the arch, as a small SH or up/side/down set in a uniform
  buffer every pass can read (the demo's `AMBIENT`).
- `atmosphere-hifi/apply.wgsl`: replaces M1's per-pixel haze with a froxel lookup (same
  function names, so M1 passes switch by flag), and adds shafts at the hero tier.
- The arch's own air and a named `archBrightness` dial in the sky pass.

## Steps

1. Tests on the TypeScript mirror: transmittance matches the analytic slab within 0.5%;
   the multiple-scattering table conserves energy (albedo 1 gives no gain); sky light
   is continuous as the star crosses the horizon.
2. Implement behind `?flags=atmo-hifi`; compare with M1's output in the workbench.

## Definition of done

- Tests pass; no visible seam between terrain and sky at the ring presets in the software capture; M1's look is unchanged with the flag off.

## Needs a real GPU

The agent's own checks are the tests, a low-resolution software-rendered screenshot
compared with a stored one, and CPU time; numbers from software rendering are never
reported as performance. The items below run with `pnpm bench --gpu-check render-atmosphere-hifi` on
Paul's computer, results committed to the pull request, which carries the
`needs-gpu-check` label until then (decision `2026-12-08-rr4-real-gpu-checks`):

Atmosphere GPU time (laptop 0.9 ms with LUT rebuild amortised, hero 1.1 ms); the five reference views and a star-height sweep from noon to dusk, for Paul's eye.

## Out of scope

Clouds (`render-clouds`), water (`render-water`), weather-driven coefficients beyond reading them (23).
