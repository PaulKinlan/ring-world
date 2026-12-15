---
id: sky-valley-climates
title: "Make wet valleys, dry ridges and plate crossings distinct from the ground"
milestone: M4
wave: 51
package: packages/render
owns:
  - packages/render/src/clouds/model.ts
  - packages/render/src/clouds/model.test.ts
  - packages/render/src/clouds/wgsl-common.ts
  - packages/render/src/clouds/workbench.ts
  - packages/render/src/clouds/*climate*
depends_on: []
critical_path: false
size: M
design: [23-weather-atmosphere-water.md]
---

## Goal

The small software baselines show regular cloud clumps and similar first-light and dusk gradients. Treat this as a hypothesis. Verify on hardware at full resolution before changing the shader. Preserve the ring as the dominant shape.

## Consumes

Inspect src/sky/atmosphere.ts, src/clouds/model.ts, shadowmap.ts, pass.ts and the active light clock. Compare ref-first-light, ref-high-day, ref-long-dusk and ref-under-the-plate in tools/bench/visual/baselines/hardware. Coordinate with #6468 and #6441.

## Produces

Deterministic, bounded climate parameters for the existing clouds path with a repeatable workbench comparison. Use existing weather and lighting inputs. Document the mapping and fallbacks.

## Steps

1. Capture matched frames with fixed seed, camera, exposure and time. Identify repetition that survives higher resolution. If it is only a low-tier sampling artifact, address sampling there instead of globally retuning density.
2. For wet valleys, break a low bank around a distant ridge. For dry ridges, bias coverage toward stretched high wisps. During a plate crossing, synchronise distant shade with actual occlusion. Interpolate continuously, including the ring seam. Avoid baking an artistic sun direction into cylinder scenes.
3. Use the current pass and existing quality tiers. Expose an opt-in comparison before proposing a default change. Preserve Low, clear weather, night stars, reduced motion and cloud shadow alignment.

## Definition of done

- [ ] Three seeds × dawn/noon/dusk × Low/High, plus one source-lit cylinder. Supply matching before/after and motion over a seam. Record median and p95 cloud/frame GPU time. No extra full-screen pass or new eager assets.
- [ ] Demonstrate no brightness flash at clock reset and no obvious tiled copies during flight. Run cloud and sky suites and review baseline drift before changing any golden.
- [ ] Verify the opt-in path on the deployed skeleton and confirm unchanged behaviour with it off. Log reproduction commands, seed or environment, measurements and limitations in docs/log. Run pnpm check on the current head with latest main integrated.

## Out of scope

No sky-glory consolidation, clock rewrites, weather simulation redesign or blanket baseline regeneration.

## Needs a real GPU

Record browser, adapter, resolution, quality tier, camera, flags and comparative timing on hardware. Link captures outside Git per #5306. Label missing hardware checks explicitly with needs-gpu-check and state what is pending. Software captures can establish composition only.
