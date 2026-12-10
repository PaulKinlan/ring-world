---
id: feat-flycycle-and-ship-boost-hud
title: "Unified Flycycle & Pulse-Boost Ship Cockpit HUD, Slipstream & Time-Trials Pack"
milestone: M2
wave: 26
package: apps/web
owns:
  - apps/web/src/flight-deck/**
  - apps/web/src/flight-trials/**
  - apps/web/src/craft-slipstream/**
  - packages/render/src/craft-slipstream/**
depends_on:
  - sim-flycycle-and-boost
  - sim-suborbital-chord-drive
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

Consolidate the ring habitat **Arcward Flycycle** and **Pulse-Boost Ship** flight experience into a modular, zero-`packages/core`-churn cockpit pack wired cleanly into the existing `?flags=craft` bridge (`apps/web/src/craft/bridge.ts` & `controller.ts`):
1. **Cockpit Telemetry Deck (`?flags=flight-deck`, `Alt+Shift+F`):** live SVG artificial horizon, heading tape, Mach number against local scale height `H = 8500 / g`, spinward/anti-spinward `v^2 / R` apparent-gravity readout, `2 * omega * dv` Coriolis deflection, boost pulse charge (`0..100%`), and stall/overspeed warnings across Walk, Flycycle, and Ship profiles.
2. **Craft Slipstream & Mach Shock Pass (`?flags=craft-slipstream`, `Alt+Shift+S`):** auto-discovered `CraftSlipstreamPass` (`order = PASS_ORDER.clouds + 36`) rendering ionized twin wingtip ribbons and Mach boost shock rings in cylinder space (`deltaPosS` + `cylinderCamRelPos`).
3. **Flycycle & Ship Time-Trial Courses (`?flags=flight-trials`, `Alt+Shift+T`):** deterministic curated checkpoint courses across Great, Small, and Bishop presets with seam-safe `deltaPosS` gates, Gold/Silver/Bronze medal targets, and `try/catch`-guarded `localStorage` personal-best persistence.

## Consumes

- From `@arcward/core` (read-only): `CraftTier`, `FrameContext`, `PASS_ORDER`, `RenderPass`, `RenderPassFactory`, `RingPos`, `RingSpec`, `deltaPosS`, `floorMod`, `normalisePos`.
- From `@arcward/detmath`: `dsin`, `dcos`, `dsqrt` (`0` banned `Math.sin`/`Math.cos`/`Math.hypot`/`**`).
- From `@arcward/sim`: `sim-flycycle-and-boost` & `sim-suborbital-chord-drive` kinematic/ballistic telemetry exposed on the craft worker/main bridge.
- From `@arcward/render`: `CYLINDER_MATH_WGSL`, `HifiFrameContext`, shared `depthTex`, and `sharedColorPass` coalescing.

## Produces

- `apps/web/src/flight-deck/{telemetry,ui,boot,flight-deck.test}.ts` + `apps/web/src/flags/flight-deck.ts`: lazy-loaded telemetry HUD deck (`0` bytes on bare `/`).
- `apps/web/src/flight-trials/{courses,timer,ui,boot,flight-trials.test}.ts` + `apps/web/src/flags/flight-trials.ts`: deterministic ring habitat flight courses, split timer, and SVG elevation profile.
- `packages/render/src/craft-slipstream/{slipstream.ts,slipstream.wgsl,pass.ts,pass.test.ts,pass.browser.test.ts}` & `apps/web/src/craft-slipstream/{wake,render-bridge,boot,slipstream.test}.ts` + `apps/web/src/flags/craft-slipstream.ts`.
- Shared `#5106` UI & keyboard guarantees across all 3 modules: `0` `innerHTML`, `0` `.aw-ui[hidden]`, `0` `!important`, `body:has(.aw-ui.aw-clean)` screenshot hiding, `try/catch` modal checks (`dialog[open]` + `[aria-modal="true"]:not([hidden])`), `isComposing`/`keyCode === 229`/`composedPath()[0]`, scoped `host` `keydown` preserving `Escape` and `KeyH`, discrete `role="status"` `aria-live="polite"`, and complete `stop()`/`destroy()` teardown.

## Steps

1. Land and verify each shard behind its own flag (`flight-deck`, `craft-slipstream`, `flight-trials`) with isolated lazy flag boots (`apps/web/src/flags/*.ts`) and zero edits to `packages/core` or `apps/web/src/flags/registry.ts`.
2. Wire optional craft pose/boost telemetry hooks onto the existing `craft` bridge so Flycycle boosts and Ship pulse sprints trigger live Mach readouts, slipstream shock rings, and course gate splits together without double-allocating `MessagePort` payloads.
3. Verify each shard's Node tests, deterministic wrapping at `ts0 = 1e308` and `-0`, keyboard `#5106` suite, `@arcward/web` build, and Metal 3 WebGPU browser tests.

## Definition of done

- Bare `/` incurs `0` extra bundle bytes, `0` GPU buffers/draws, and `0` CPU ticks from any flight-pack module.
- Enabling `?flags=craft&flags=flight-deck&flags=craft-slipstream&flags=flight-trials` enables the cockpit deck, wingtip slipstream/boost shock rings, and time-trial course gates cleanly with zero console/WebGPU errors and `<= 0.15 ms` slipstream GPU cost on Metal 3.
- All Node Vitest suites (`flight-deck`, `flight-trials`, `craft-slipstream`), `biome check`, `tsc --noEmit`, `node tools/check/src/cli.ts`, and `pnpm --filter @arcward/web build` pass (`0` raw `performance.now()` in tests).

## Needs a real GPU

- Measure `CraftSlipstreamPass` paired active vs dormant (`speedMps < 1.5`) Metal 3 `gpu.*` timings at `1080p` and `1440p` (`<= 0.15 ms` active target, `0` validation errors, crisp depth occlusion behind terrain ridges and craft hull).

## Out of scope

- Authoritative multiplayer ghost/leaderboard sync (`packages/region` M4).
- Breaking `SimToMain` / `MainToRender` protocol changes in `packages/core`.
