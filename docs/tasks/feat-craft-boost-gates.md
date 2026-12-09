---
id: feat-craft-boost-gates
title: "Procedural airborne boost rings & Flycycle/Ship valley speed-trial courses (?flags=craft-boost-gates)"
milestone: M2
wave: 25
package: packages/render
owns:
  - packages/render/src/craft-boost-gates/**
  - apps/web/src/craft-boost-gates/**
  - apps/web/src/flags/craft-boost-gates*
depends_on:
  - sim-craft-bridge
  - render-craft
  - ui-craft
critical_path: false
size: M
design:
  - 01-physics-and-scale.md
  - 04-rendering.md
  - 08-performance-and-observability.md
  - 21-player-movement-and-camera.md
  - 30-accessibility.md
  - 34-rendering-pipeline.md
---

## Goal

Add optional, flag-gated procedural airborne **Boost Gates & Valley Speed-Trial Courses** behind `?flags=craft-boost-gates` (building on `#331` and `#1115`) without any breaking changes to `packages/core`. Deterministically places sequences of chevroned ring gates above scenic valleys, canyons, and rim approaches from the active `RingSpec` + `RingContext` terrain heightfield, renders them on the GPU via an auto-discovered `CraftBoostGatesPass` (`cylinderCamRelPos` / `deltaPosS` great-ring wrapping), triggers timed boost charges and split times on the main/craft bridge when riding the Flycycle or flying the Ship, and awards deterministic silver/gold course times with zero main-bundle cost and `0` GPU draw calls when the flag is absent.

## Consumes

- From `@arcward/core` (read-only): `CraftTier`, `FrameContext`, `PASS_ORDER`, `RenderPass`, `RenderPassFactory`, `RingPos`, `RingSpec`, `deltaPosS`, `floorMod`.
- From `@arcward/rng` / `@arcward/noise`: deterministic ring/sector-seeded course layout (`Pcg32`) derived solely from `spec.seed` and `(s, u)`.
- From `@arcward/worldgen` (`sharedMainRingContext`): elevation sampling along candidate valley tracks so every gate clears ground + water height with deterministic altitude margins.
- From `@arcward/render`: `CYLINDER_MATH_WGSL`, `HifiFrameContext`, `SCENE_COLOR_FORMAT`, `SCENE_DEPTH_FORMAT`, `composeWgsl`.
- From `@arcward/web` (`apps/web/src/craft/bridge.ts` & `controller.ts`): existing craft tier/pose telemetry and speed/boost triggers without altering `packages/core` worker protocols.

## Produces

- `packages/render/src/craft-boost-gates/{courses,pass,gates.wgsl}.ts`:
  - `generateValleyBoostCourse(spec, originS, originU, elevationFn): readonly BoostGateSpec[]` — deterministic 8–12 gate slalom course along ridges and valleys using `Pcg32` (`MAX_VISIBLE_GATES = 24`, fixed scratch buffers, `0` per-frame heap allocations).
  - `CraftBoostGatesPass` (`flag = 'craft-boost-gates'`, `order = PASS_ORDER.groundcover + 18`): instanced emissive chevron ring pass coalescing into `sharedColorPass` or depth-aware fallback, respecting `reducedMotion` (static steady emissive rim instead of scrolling pulse).
- `apps/web/src/craft-boost-gates/{session,boot}.ts` & `apps/web/src/flags/craft-boost-gates.ts`:
  - Collision-safe gate crossing detector (`ring-cylinder` chord check using `deltaPosS`), course timer + best-split persistence in private namespaced `localStorage`, and `obs.event('craft.boost_gate.clear', ...)`.
  - Accessible, `innerHTML`-free HUD split toast (`aria-live="polite"`) reusing existing keyboard guards (`[aria-modal="true"]:not([hidden])`, `isComposing`, `composedPath()[0]`, `isEditableKeyTarget`) and `.aw-clean` screenshot hiding.
- Tests (`0` raw `performance.now()`): Node unit tests for course determinism, gate traversal scoring, great-ring `deltaPosS` wrapping, reduced-motion WGSL guards, and Metal/Chromium browser smoke test.

## Steps

1. Write failing deterministic course generator and gate-intersection tests (`courses.test.ts`, `session.test.ts`).
2. Implement `generateValleyBoostCourse` and gate crossing math using integer-safe `deltaPosS` and terrain elevation margins.
3. Implement `gates.wgsl` and `CraftBoostGatesPass` with `try/finally` pass cleanup, `#initToken` async cancellation guards, and `0`-alloc steady-state `encode()`.
4. Wire lazy `?flags=craft-boost-gates` boot in `apps/web/src/flags/craft-boost-gates.ts` and document the course in Flag Hub.
5. Verify Node tests, Chromium WebGPU test, `biome`, `tsc --noEmit`, `node tools/check/src/cli.ts`, and `@arcward/web build`.

## Definition of done

- Visiting `?flags=craft-boost-gates&flags=craft` spawns visible, passable airborne gate arches aligned along ring terrain; clearing gates grants craft boost feedback and records deterministic split times.
- Visiting without `?flags=craft-boost-gates` incurs `0` bundle growth, `0` GPU buffers/draws, and `0` CPU overhead.
- `pnpm --filter @arcward/render exec vitest run --project node`, `pnpm --filter @arcward/web exec vitest run --project node`, `node tools/check/src/cli.ts`, `biome check`, `tsc --noEmit`, and `pnpm --filter @arcward/web build` all pass (`0` raw `performance.now()` in tests, `0` `innerHTML`).
- Zero breaking changes to `packages/core` and zero edits to unrelated passes.

## Needs a real GPU

- `CraftBoostGatesPass` renders cleanly at `<= 0.15 ms` on Apple Metal 3 (`1080p` and `1440p`) with `0` validation errors and clean depth occlusion behind terrain ridges.

## Out of scope

- Server-authoritative multiplayer race leaderboards (belongs in `packages/region` M4 tasks).
- Changes to `SimToMain` / `MainToRender` core message contracts in `packages/core`.
