---
id: render-signal-cairns
title: "WebGPU stacked stone signal cairns & subtle warm beacon lanterns (?flags=signal-cairns)"
milestone: M4
wave: 26
package: packages/render
owns:
  - packages/render/src/signal-cairns/**
depends_on:
  - render-core
  - sim-signal-cairns
critical_path: false
size: M
design:
  - 20-core-loop.md
  - 34-rendering-pipeline.md
  - 08-performance-and-observability.md
---

## Goal

Render stacked stone Trail Cairns (`20 km` horizon) and taller Signal Beacons (`500 km` horizon)
with subtle warm amber/solar lantern halos behind `?flags=signal-cairns`, auto-discovered by
`packages/render/src/frame/passes.ts` (`discoverPasses()`) with zero edits to
`packages/render/src/index.ts`, `frame/**`, `packages/core`, or `pnpm-lock.yaml`.

Follows the Wave M4-B rendering safety & performance contract:
- Zero draw calls and zero render passes when empty/dormant (`setCairns([])` / `setActive(false)` / out-of-range / degenerate viewport).
- Toroidal ring wrapping (`shortestDeltaS` across the `s = 0` seam), instanced camera-aligned stacked cairn monolith + tapered beacon crown billboards or procedural shaded monolith cards using reversed-Z `depthTex` testing (`textureDimensions > 0`, `centerClip.w > 1e-6`, `0` `pow(0)`/`normalize(0)` UB).
- Coalesces into depthless `ctx.sharedColorPass` when `!shared.hasDepth`, and closes standalone passes cleanly in `try/finally`.
- `prefers-reduced-motion` safe (WCAG 2.2 SC 2.3.1 `<= 0.25 Hz` gentle lantern warmth, static under `reducedMotion: true`).

## Produces

Under `packages/render/src/signal-cairns/`:
- `types.ts`: `SIGNAL_CAIRNS_FLAG = 'signal-cairns'`, `SIGNAL_CAIRNS_PASS_ORDER`, `SignalCairnKind` (`'cairn' | 'beacon'`), `SignalCairnRenderInput`, `SIGNAL_CAIRN_MAX_INSTANCES`, `packSignalCairnsInto` (zero-alloc frustum & distance filter + toroidal seam wrap).
- `cairns.wgsl`: vertex & fragment shader rendering multi-tier stacked stone cairn silhouettes illuminated by ambient star/sky tint plus subtle warm lantern embers / beacon flares (`0` `pow(0)` UB, guarded divisors/depth bounds).
- `pass.ts`: `SignalCairnsPass` (`export const flag = SIGNAL_CAIRNS_FLAG`, default `RenderPassFactory`), `#initToken` async preemption guard, sync pipeline fallback, post-compile GPU buffers, OOM cleanup, finite `targets` fallback, `try/finally` standalone cleanup, and `sharedColorPass` coalescing.
- `pass.test.ts`: pure Node coverage for discovery, toroidal seam wrap, culling/distance gates, `#initToken`/OOM/throw cleanup, `reducedMotion`, and Rule-9 `measureBudget` (`<= 0.30 ms` real / `3.0 ms` 10x CI cap, zero raw `performance.now()`).
- `pass.browser.test.ts`: real WebGPU verification for flag registration, dormant empty skip, Trail Cairn + Signal Beacon rendering, reversed-Z occlusion, `sharedColorPass` coalescing, `reducedMotion`, and frame budget.
