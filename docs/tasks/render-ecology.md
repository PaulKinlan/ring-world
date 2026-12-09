---
id: render-ecology
title: "Opt-in ecological vitality, pollen/spore bloom & seasonal seed-drift render pass"
milestone: M3
wave: 11
package: packages/render
owns:
  - packages/render/src/ecology/**
depends_on:
  - render-core
  - worldgen-ecology-grid
critical_path: false
size: M
design:
  - 12-living-world.md
  - 34-rendering-pipeline.md
  - 08-performance-and-observability.md
---

## Goal

Render the opt-in M3 atmospheric ecological vitality visual overlay behind `?flags=ecology` (`ECOLOGY_FLAG = 'ecology'`), auto-discovered by `discoverPasses()` in `packages/render/src/frame/passes.ts` with zero edits to `packages/render/src/index.ts` or `frame-graph.ts`.

Translates coarse ecological telemetry (producer biomass, seasonal bloom intensity, ecological stress/dieback, fauna/seed disturbance, moisture, and ring season phase) or a deterministic fallback derived from `RingSpec` and `@arcward/light` into world-anchored, reversed-Z depth-tested additive pollen, canopy spore, and damp mist particles coalescing directly into `ctx.sharedColorPass` when `!shared.hasDepth`.

## Produces

Under `packages/render/src/ecology/`:

- `types.ts`: `ECOLOGY_FLAG`, `ECOLOGY_PASS_ORDER`, `EcologyFieldInput`, `EcologyVisualBlend`, `computeEcologyBlendInto`, `computeEcologyCameraWrapInto`, `packEcologyUniforms`, `ecologyInstanceCountForQuality`, and WCAG/reduced-motion cadence guards (`<= 0.25 Hz`).
- `ecology.wgsl`: vertex + fragment shader implementing torus-wrapped world billboards, center-clip & reversed-Z depth culling (`depthTex`), finite dimension/divisor guards, `prefers-reduced-motion` drift scaling, and additive HDR fade without `pow(0, y)` UB.
- `pass.ts`: `EcologyPass` (`RenderPass`), exporting `flag = ECOLOGY_FLAG` and default `RenderPassFactory`, zero-draw fast-skip when inactive / vacuum (`airDensity <= 0.005`) / high altitude (`> 120 m`), `#initToken` async cancellation, post-compile uniform buffer allocation, coalesced `sharedColorPass` path, and `try/finally` standalone pass view cleanup.
- `pass.test.ts`: pure Node coverage for auto-discovery, uniform packing, seasonal hue & reduced-motion guarantees, lifecycle guards (`#initToken`, OOM rollback, partial `targets`, `try/finally`), and `measureBudget` Rule-9 bounds.
- `pass.browser.test.ts`: real WebGPU verification (`?flags=ecology` registration, vacuum skip, day/night/reduced-motion rendering, reversed-Z near occlusion, `sharedColorPass` coalescing, and Rule-9 CPU encode budget).
