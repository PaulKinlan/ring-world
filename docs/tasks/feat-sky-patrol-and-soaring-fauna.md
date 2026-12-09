---
id: feat-sky-patrol-and-soaring-fauna
title: "High-altitude soaring flocks & Niven-inspired sky-rider encounters (?flags=sky-patrol)"
milestone: M3
wave: 25
package: packages/render
owns:
  - packages/render/src/sky-patrol/**
  - apps/web/src/sky-patrol/**
  - apps/web/src/flags/sky-patrol*
depends_on:
  - worldgen-fauna
  - sim-fauna
  - render-fauna
  - audio-fauna
  - web-fauna-flag
critical_path: false
size: M
design:
  - 01-physics-and-scale.md
  - 08-performance-and-observability.md
  - 12-living-world.md
  - 25-audio.md
  - 30-accessibility.md
  - 34-rendering-pipeline.md
---

## Goal

Bring the upper ring atmosphere to life behind `?flags=sky-patrol` by adding **High-Altitude Soaring Flocks & Niven-inspired Sky-Rider Encounters**: wide-winged glider packs and solitary thermal-riding leviathans circling along canyon rims and thermal updraft columns at `150 m – 2,800 m` altitude. Extends existing `FaunaPass` / `@arcward/worldgen` species grammars visually, emits spatial wind/call captions via `AudioCaptions` (`packages/audio` / `@arcward/ui`) when thermals carry flyers overhead, and exposes detailed wing-morph / altitude ecology data when inspected through `SurveyLens`.

## Consumes

- From `@arcward/core` (read-only): `FrameContext`, `PASS_ORDER`, `RenderPass`, `RenderPassFactory`, `RingPos`, `RingSpec`, `deltaPosS`.
- From `@arcward/worldgen`: deterministic biome/species tables (`worldgen/fauna`) and `sharedMainRingContext` elevation/biome sampling.
- From `@arcward/render`: `FaunaPass` mesh conventions (`packages/render/src/fauna/{meshes,types}.ts`), `CYLINDER_MATH_WGSL`, `SCENE_COLOR_FORMAT`, `SCENE_DEPTH_FORMAT`, `composeWgsl`, and `SurveyLens` target query bridge (`packages/render/src/survey-lens/pass.ts`).
- From `@arcward/audio` (`packages/audio/src/fauna` & `packages/audio/src/captions`): spatial soaring call/wingbeat cue playback and WCAG caption triggers (`obs.event('audio.caption', ...)` or caption sink).

## Produces

- `packages/render/src/sky-patrol/{flock,meshes,sky-patrol.wgsl,pass}.ts`:
  - `computeSoaringFlockPose(spec, camPos, timeS, out)`: deterministic zero-allocation flock orbit + banking Kinematics aligned to ring curvature (`deltaPosS`), with `reducedMotion` damping rapid wingbeats to steady serene gliding.
  - Procedural wide-aspect glider / sky-mantle / thermal-rider meshes (`buildSkyPatrolMeshes`) and `SkyPatrolPass` (`flag = 'sky-patrol'`, `order = PASS_ORDER.sky + 60`) rendered at long atmospheric range with distance aerial-perspective haze matching `atmosphere-hifi`.
- `apps/web/src/sky-patrol/{bridge,boot}.ts` & `apps/web/src/flags/sky-patrol.ts`:
  - Lazy `?flags=sky-patrol` controller connecting thermal updraft locations (`ring-thermals` when present, deterministic ridge thermals otherwise) to soaring patrols, feeding spatial cues to `AudioFaunaPlayer` + accessible `AudioCaptions`, and registering inspectable descriptors for `SurveyLens`.
- Unit & browser tests (`0` raw `performance.now()`): determinism, NaN/extreme-ring pose guards, `reducedMotion` banking limits, zero-draw dormant skip, `AudioCaptions` formatting (`0` `innerHTML`), and Metal 3 WebGPU verification.

## Steps

1. Write failing deterministic flock kinematics & great-ring `deltaPosS` placement tests (`flock.test.ts`).
2. Implement procedural wide-span glider/sky-rider meshes and atmospheric `sky-patrol.wgsl` shader with `normalize(0)`/`pow(0)` guards.
3. Implement `SkyPatrolPass` with `#initToken` async safety, `try/finally` render-pass guards, and distance culling beyond aerial visibility horizon.
4. Wire `?flags=sky-patrol` boot in `apps/web/src/flags/sky-patrol.ts` connecting `AudioCaptions` (`aria-live="polite"`, opt-in sound/caption toggle) and `SurveyLens` metadata.
5. Run Node tests, Chromium WebGPU test, `biome`, `tsc --noEmit`, `node tools/check/src/cli.ts`, and `@arcward/web build`.

## Definition of done

- Enabling `?flags=sky-patrol` displays distant circling soaring flocks & high-altitude sky-riders over ridges and thermals, surfaces descriptive species/altitude callouts in `SurveyLens`, and emits non-spammy spatial captions through `AudioCaptions`.
- `SkyPatrolPass` skips with `0` GPU buffer uploads when `0` flyers are in view or the flag is off.
- Node tests, Chromium browser test, `biome check`, `tsc --noEmit`, `node tools/check/src/cli.ts`, and `@arcward/web build` pass cleanly (`0` raw `performance.now()`, `0` `innerHTML`).

## Needs a real GPU

- Verify `gpu.sky-patrol` frame cost stays `<= 0.25 ms` on Apple Metal 3 at `1080p` and `1440p` with crisp distant silhouettes against `SkyPass` / `AtmosphereHifiPass` and zero flickering under TAA (`ResolvePass`).

## Out of scope

- Rideable creature mounting/combat mechanics or persistent sim-worker entity simulation (`sim-fauna` owns ground creature sim).
- Modifying `packages/core` snapshot layouts or breaking `FaunaPass` exports.
