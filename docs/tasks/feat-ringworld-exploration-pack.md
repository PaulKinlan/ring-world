---
id: feat-ringworld-exploration-pack
title: "Sharded Ringworld Exploration Pack (10 Isolated ?flags=<tool> Field Instruments & Wayfinding Tools)"
milestone: M3
wave: 26
package: apps/web
owns:
  - apps/web/src/waypoints/**
  - apps/web/src/eclipse-watch/**
  - apps/web/src/biome-scanner/**
  - apps/web/src/thermal-radar/**
  - apps/web/src/arch-lens/**
  - apps/web/src/star-compass/**
  - apps/web/src/ring-codex/**
  - apps/web/src/outpost-radio/**
  - apps/web/src/ambient-mixer/**
  - apps/web/src/flythrough-tours/**
depends_on:
  - sim-atlas
  - ui-atlas-and-waypoints
  - survey-pointer
  - worldgen-notable-features
  - sim-ring-thermals
  - audio-ambience
  - ui-flag-hub
critical_path: false
size: L
design:
  - 01-physics-and-scale.md
  - 02-star-and-day-night.md
  - 03-procedural-generation.md
  - 08-performance-and-observability.md
  - 09-parallel-development.md
  - 30-accessibility.md
---

## Goal

Define a cleanly sharded pack of 10 opt-in **Ringworld Exploration Instruments** so multiple agents or contributors can build and ship each tool in parallel (`1` tool = `1` self-contained `apps/web/src/<tool>/` folder + `1` lazy `apps/web/src/flags/<tool>.ts` entry) with zero `packages/core` changes, zero bundle cost on bare `/`, and strict `#5106` accessibility/UI parity:
1. `waypoints` — Sector & coordinate bookmark manager with shareable `/r/<ring>/<sector>/<s,u>` URLs.
2. `eclipse-watch` — Shadow-square eclipse countdown, penumbra transit timeline, and dawn/dusk windows (`@arcward/light`).
3. `biome-scanner` — Live terrain, moisture, temperature, elevation, and local species readout (`@arcward/worldgen`).
4. `thermal-radar` — 2D polar/chord sweep of nearby Builder Spires, Waterfall Mist, and Rim-Cascade uplifts (`@arcward/sim/thermals`).
5. `arch-lens` — Survey reticle inspector & geometric triangulation of visible Arch ridges, antipode arcs, and rim walls (`deltaPosS` / `@arcward/detmath`).
6. `star-compass` — Spinward (`+s`), anti-spinward (`-s`), rimward (`+/-u`), solar, and artificial-rail heading rose (`0` `Math.sin`/`Math.cos`).
7. `ring-codex` — Offline encyclopedic field guide indexing ring classes (`great`, `small`, `orbital`), physical scales, and discovered landmarks.
8. `outpost-radio` (`Alt+Shift+O`) — Procedural `118.0–136.0 MHz` receiver scanning Builder Relays, Rimwall Weather Buoys, Canyon Beacons, and Arch Survey Transponders with `createElementNS` SVG spectrum meter.
9. `ambient-mixer` — Opt-in live gain sliders & solo/mute controls across procedural wind, water, fauna, chimes, and glider layers (`WebAudio`).
10. `flythrough-tours` — Curated camera & craft autopilot sightseeing loops across Great, Small, and Bishop landmarks.

## Consumes

- From `@arcward/core` (read-only): `absS`, `wrapAbsS`, `fromAbsS`, `normalisePos`, `deltaS`, `deltaPosS`, `RingPos`, `RingSpec`.
- From `@arcward/detmath`: `dsin`, `dcos`, `dsqrt` (`0` banned `Math.{sin,cos,tan,exp,log,pow,hypot,cbrt,random}`, `Date`, or `**`).
- From `@arcward/light` & `@arcward/worldgen`: deterministic day/night lighting, eclipse geometry, and climate/biome queries.
- From `@arcward/obs`: `obs.event` / `obs.error` for lazy import error capture and user interaction telemetry.

## Produces

- Per-tool isolated runtime + UI + unit tests under `apps/web/src/<tool>/{*.ts,*.test.ts}` and lazy dynamic `import` entrypoint `apps/web/src/flags/<tool>.ts`.
- Uniform invariants enforced across all 10 tools:
  - **Zero bare-`/` impact:** dynamic `import(...)` executes only when `?flags=<tool>` is active, catching errors via `.then(...).catch(...)` + `obs.error`.
  - **`#5106` UI & keyboard hygiene:** `0` `innerHTML`, `0` `.aw-ui[hidden]`, `0` `!important`, `body:has(.aw-ui.aw-clean)` screenshot hiding, `try/catch` around `querySelector` modal checks (`dialog[open]` + `[aria-modal="true"]:not([hidden])`), `isComposing` / `keyCode === 229` / `composedPath()[0]` guards, collision-free `Alt+Shift+<Key>` shortcuts, discrete `role="status"` `aria-live="polite"`, and full DOM + `<style>` + listener teardown in `stop()`/`destroy()`.
  - **Float64 & coordinate safety:** handles `ts0 = 1e308`, seam wrap across `s = 0` (`deltaPosS`), `-0 -> +0` normalization, `NaN`/non-positive circumference rejection, and `try/catch`-wrapped `localStorage`.

## Steps

1. Claim or shard individual tools one PR per `<tool>` (`1` agent per `apps/web/src/<tool>/` + `apps/web/src/flags/<tool>.ts`).
2. Rely on `ui-flag-hub` auto-discovery so no tool PR edits `flag-hub/catalog.ts`, `flags/registry.ts`, or `packages/core`.
3. Write unit tests first covering seam-wrap arithmetic (`ts0 = 1e308`, `s = 0`), `NaN`/`-0` sanitization, `#5106` UI/keyboard isolation, and post-`stop()` safety (`0` raw `performance.now()`).
4. Verify `biome check`, `tsc --noEmit`, `@arcward/web` Node Vitest, `node tools/check/src/cli.ts`, and `pnpm --filter @arcward/web build`.

## Definition of done

- Each claimed `<tool>` flag loads lazily only when requested via `?flags=<tool>`, renders cleanly with full keyboard/screen-reader accessibility (`0` `innerHTML`, `0` `!important`, `0` `.aw-ui[hidden]`), tears down with zero leaked nodes or styles, and passes all static, unit, and build checks cleanly.

## Needs a real GPU

- Optional visual smoke check on preview URL behind `?flags=<tool>` (tools in this pack are DOM/SVG HUD & telemetry overlays without custom WebGPU render passes).

## Out of scope

- Adding shared worker messages to `packages/core` (any future tool needing new sim/render worker telemetry must first ship an additive `contract-*` PR).
- Editing `apps/web/src/workers/render.ts`, `packages/core`, or sibling tools' folders inside a single tool PR.
