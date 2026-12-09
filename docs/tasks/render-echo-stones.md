---
id: render-echo-stones
title: "WebGPU resonance monoliths & harmonic pulse rings for shared-world Echo-Stones (?flags=echo-stones, Refs #193)"
milestone: M4
wave: 15
package: packages/render
owns:
  - packages/render/src/echo-stones/**
depends_on:
  - render-core
critical_path: false
size: M
design:
  - 08-performance-and-observability.md
  - 22-multiplayer.md
  - 25-audio.md
  - 34-rendering-pipeline.md
---

## Goal

Render physical **Resonance Echo-Stones** behind `?flags=echo-stones` (`ECHO_STONES_FLAG = 'echo-stones'`, `Refs #193`): faceted weathered stone/crystal monoliths anchored onto the ring cylinder via cancellation-free `cylinderCamRelPos` / `cylinderRotateNormal`, accompanied by subtle diegetic HDR harmonic pulse rings and an embedded resonant glyph collar colored per acoustic timbre (`crystal`, `brass`, `basalt`, `reed`) and modulated by weathering `patina`, `cadence`, and `activation` state. Coalesces directly into `sharedColorPass` when `!prepassRan && sharedColorPass.hasDepth` and cleanly falls back to a single depth+color `load/store` pass otherwise, skipping with `0` GPU buffer writes and `0` draw calls when dormant (`0` visible stones).

## Consumes

- From `@arcward/core` (read-only): `FRAME_UNIFORMS_WGSL`, `FrameContext`, `PASS_ORDER`, `RenderPass`, `RenderPassFactory`, `RingPos`, `RingSpec`, `deltaPosS`.
- From `@arcward/render` internals: `HifiFrameContext`, `SCENE_COLOR_FORMAT`, `SCENE_DEPTH_FORMAT`, `ShadowResources`, `shadowAtWgsl`, `AmbientResources`, `ambientSampleWgsl`, `CYLINDER_MATH_WGSL`, `composeWgsl`.

## Produces

- `packages/render/src/echo-stones/types.ts`: closed timbre/cadence render presets, packed 80-byte instance layout (`MAX_VISIBLE_ECHO_STONES = 48`), zero-alloc `packVisibleEchoStonesInto` (`deltaPosS` great-ring wrapping), and outward CW-wound procedural hexagonal monolith + collar + core crystal mesh generator (`buildEchoStoneMesh`).
- `packages/render/src/echo-stones/echo-stones.wgsl`: composed WGSL vertex/fragment shaders for `vsMonolith` / `fsMonolith` (shadowed/GTAO PBR stone + brass collar + resonant glyph band) and `vsPulseRing` / `fsPulseRing` (gentle `<= 1.2 Hz` non-flashing additive HDR harmonic pulse rings, disabled under `reducedMotion`), free of `pow(0)` and `normalize(0)` UB.
- `packages/render/src/echo-stones/pass.ts`: auto-discovered `EchoStonesPass` (`flag = 'echo-stones'`, `order = PASS_ORDER.groundcover + 8 = 248`) with zero-alloc `encode()`, `setEchoStones()`, `setReducedMotion()`, `#initToken` async fences, and `try/finally` view cleanup.
- `packages/render/src/echo-stones/pass.test.ts` & `packages/render/src/echo-stones/pass.browser.test.ts`: Node unit tests (discovery gating, `deltaPosS` wrap, zero-draw fast skip, OOM cleanup, `#initToken` race, reduced-motion, WGSL UB guards) and real Chromium/Metal WebGPU pixel + timestamp budget checks (`<= 0.30 ms`).

## Definition of done

- `pnpm -s biome check`, `node tools/check/src/cli.ts`, `@arcward/render typecheck` & `lint`, Node `pass.test.ts`, Chromium WebGPU `pass.browser.test.ts`, and `@arcward/web build` all pass cleanly (`0` raw `performance.now()` in `*.test.ts`).
- Apple Metal 3 `gpu.echo-stones` stays `<= 0.30 ms` at `1080p` / `1440p` with `0` WebGPU/console errors.
- Zero edits to `packages/core`, `packages/render/src/index.ts`, `packages/render/src/frame/**`, or `pnpm-lock.yaml`.
