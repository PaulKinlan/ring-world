---
id: render-caves-lighting
title: "Cave interior skylight shafts, bounce attenuation, and suit/torch point lights"
milestone: M3
wave: 17
package: packages/render
owns:
  - packages/render/src/caves-lighting/**
depends_on: [render-hifi-integration, worldgen-caves]
critical_path: false
size: M
design: [16-caves-and-underground.md, 34-rendering-pipeline.md]
---

## Goal

Illuminate caves, sinkholes, builders' undercrofts, and starwells cleanly without skybox ambient bleed (`16-caves-and-underground.md`): skylight shafts descending down sinkholes and cave mouths, subtle cosmic nadir glow in starwell openings, warm ground/rock bounce near shafts, and dynamic torch/suit-lamp point-light cones that respect depth occlusion and floating-origin wrapping while running `0.00 ms` (0 draw calls) during surface daylight flight.

## Consumes

- `FrameUniforms` (`FRAME_UNIFORMS_WGSL`), `PASS_ORDER`, `RenderPass`, `RenderPassFactory`, `RingSpec` from `@arcward/core`.
- Live sky/star radiance from `@arcward/light` (`lightAtInto`).
- M1.5 `HifiFrameContext` (`sharedColorPass`, `targets.internalWidth/Height`, reversed-Z `depthView`).
- Structural `CaveLightingEntrance` / `CavePointLight` inputs pushed from callers / worldgen (`worldgen-caves`, `#1268`), cleanly isolated from `@arcward/worldgen` layer imports.

## Produces

- `packages/render/src/caves-lighting/types.ts`: `CAVES_LIGHTING_FLAG = 'caves-lighting'`, `CAVES_LIGHTING_PASS_ORDER`, uniform packing & spatial shaft/point-light state (`computeCaveLightingInto`, floating-origin cylindrical wrapping, fast-path skip detection).
- `packages/render/src/caves-lighting/caves-lighting.wgsl`: Fullscreen triangle pass using `textureDimensions(depthTex, 0)`, edge-preserving reversed-Z depth normal reconstruction, skylight shaft column attenuation + bounce, starwell under-ring cosmic glow, and inverse-square point-light / suit-headlamp illumination with WCAG-safe <= 0.35 Hz ember pulse.
- `packages/render/src/caves-lighting/pass.ts`: Auto-discovered `RenderPassFactory` (`export const flag = 'caves-lighting'`, coalesces into `sharedColorPass` using `targets.internalWidth/Height` or standalone `loadOp: 'load'` pass with `try/finally` cleanup and zero per-frame allocations).
- `apps/web/src/flags/caves-lighting.ts`: Feature flag entry (`?flags=caves-lighting`, off by default).

## Steps

1. Unit tests (`caves-lighting.test.ts` + `pass.test.ts`) verifying surface skip (`0` lights/shafts/enclosure -> `active = false`), skylight attenuation, seam-safe shaft wrapping (`deltaAlong`), TAA dynamic resolution `sharedColorPass` viewport sizing, pipeline/buffer teardown on error or `destroy()`, and WCAG pulse limits.
2. WebGPU browser tests (`pass.browser.test.ts`) compiling WGSL cleanly, validating zero WebGPU errors under reversed-Z depth (`0` sky bleed, lit rock wall vs unlit background, point light + starwell shafts, coalesced TAA dynres targets), and meeting CPU/GPU budgets.
3. Apple Metal 3 real-GPU check.

## Definition of done

- All Node and Chromium WebGPU tests pass (`0` raw `performance.now()`, `0` banned `Math.*` if mirrored outside test).
- `node tools/check/src/cli.ts`, `turbo typecheck lint --affected`, and `@arcward/web build` pass.
- Flagged behind `?flags=caves-lighting` (`apps/web/src/flags/caves-lighting.ts`), `0` overlap with `packages/render/src/underground-caves/**`.

## Needs a real GPU

Run `vitest run --project chromium-isolated src/caves-lighting/pass.browser.test.ts` and `pnpm bench` on Apple Metal 3:
- Cave lighting GPU pass stays `<= 0.35 ms` hero GPU (`<= 0.20 ms` laptop GPU) when underground/lit, and `0.00 ms` (`0` draw calls) when outside caves with lamps inactive.

## Out of scope

- Particle/crystal bioluminescent glow (`underground-caves`, `#1111`), procedural cave SDF generation (`worldgen-caves`, `#1268`).
