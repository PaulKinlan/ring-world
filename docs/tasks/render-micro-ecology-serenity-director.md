---
id: render-micro-ecology-serenity-director
title: "Core MicroEcologySerenityDirector (<= 2 per vista) and Options Life Density control"
milestone: M4
wave: 40
package: packages/render
owns:
  - packages/render/src/frame/micro-ecology-director.ts
  - packages/render/src/frame/micro-ecology-director.test.ts
  - packages/render/src/frame/pass-filter.ts
  - packages/render/src/frame/passes-lazy.ts
  - packages/render/src/frame/passes-lazy.test.ts
  - packages/render/src/frame/renderer.ts
  - apps/web/src/options-drawer/life-density.ts
  - apps/web/src/options-drawer/life-density.test.ts
  - apps/web/src/options-drawer/preferences.ts
  - apps/web/src/options-drawer/boot.ts
  - apps/web/src/options-drawer/options-drawer.test.ts
  - apps/web/src/skeleton/wire.ts
  - apps/web/src/skeleton/wire.test.ts
depends_on: [render-fauna]
critical_path: true
size: M
design: [72-spore-procedural-uniqueness-and-world-experiences.md, 12-living-world.md, 34-rendering-pipeline.md, 67-ui-house-style.md]
---

## Goal

Graduate ambient micro-ecologies into Arcward's core experience without URL flag sprawl by implementing a zero-allocation `MicroEcologySerenityDirector` inside `packages/render/src/frame/` that enforces a hard `<= 2` active micro-ecologies per vista cap in default `Serene` mode (with smooth habitat/distance/time-of-day cross-fades and lazy post-first-view pass chunk loading) controlled by a single persisted Options control (`Life Density: Minimal / Serene / Rich`, default `Serene`) in `apps/web/src/options-drawer/` (tracked in `#5672`, decision `docs/decisions/2026-12-13-wave-40-procedural-uniqueness-and-living-diversity.md`).

## Consumes

- `packages/render/src/frame/{pass-filter.ts,passes-lazy.ts,renderer.ts}` (lazy pass registry, `PASS_METADATA`, `Renderer` frame loop & dynamic pass mounting)
- `apps/web/src/options-drawer/{preferences.ts,boot.ts}` (`arcward.options.v1` persistence & `World & Visuals` section)
- `apps/web/src/skeleton/wire.ts` (boot preference forwarding to render worker & `low-start.ts` low-quality gating)
- `tools/check/src/ratchets/default-flags-ceiling.ts` (`MAX_DEFAULT_ON_FLAGS = 69` — MUST NOT increase!)
- `docs/design/72-spore-procedural-uniqueness-and-world-experiences.md` (§5.1–§5.2 serenity scoring, hysteresis, and `LifeDensityMode` contract)

## Produces

- `packages/render/src/frame/micro-ecology-director.ts` (`<= 600` LOC) + `micro-ecology-director.test.ts`:
  - `LifeDensityMode = 'minimal' | 'serene' | 'rich'` (`DEFAULT_LIFE_DENSITY_MODE = 'serene'`).
  - `MANAGED_MICRO_ECOLOGY_IDS`: `['kelp-forest', 'reef-shoals', 'meadow-fireflies', 'meadow-butterflies', 'river-dragonflies', 'canyon-swifts', 'sky-flocks', 'thermal-eagles'] as const`.
  - `MicroEcologyPassControl` duck-typed optional pass hook: `setSerenityGain?(gain: number, densityScale: number): void`.
  - `MicroEcologySerenityDirector`:
    - Pure, allocation-free per-frame evaluator (`evaluate(input, dtS)`) scoring each managed slot `[0, 1]` from habitat cues (altitude AGL, bathymetry/water proximity, terrain relief/slope, biome cover), time-of-day (`sunDirZ` + `duskResponse`), ring condition (`wrecked` / airless -> `0`), and O'Neill Option B window-strip suppression.
    - Hard active-slot caps: `minimal -> 0`, `serene -> 2` (`densityScale = 0.75`), `rich -> 3` (`densityScale = 1.0`), with `>= 4.0 s` minimum dwell and `+0.08` takeover margin hysteresis so vistas never flicker at habitat borders.
    - Smooth exponential fade (`tau = 0.6 s`, `gain` in `[0, 1]`); slots with `gain <= 0.005` report inactive so passes execute their `0`-draw early skip (`0.00 ms` GPU).
    - Emits lazy pass IDs to mount post-first-view only when a managed slot crosses `> 0.15` suitability (never during initial bare `/` boot, and never when `mode === 'minimal'` or `lowStart`).
    - Honors explicit URL overrides: `?flags=<id>` marks a pass eligible; `?flags=no-<id>` / `?flags=-<id>` hard-mutes it.
- `packages/render/src/frame/pass-filter.ts`, `passes-lazy.ts`, & `renderer.ts`:
  - Integrates `MicroEcologySerenityDirector` into `Renderer` (`renderer.ts` frozen cap `1867` LOC, current `1864` -> `<= +3` net LOC delta by putting all orchestration inside `micro-ecology-director.ts`!).
  - Invokes `pass.setSerenityGain?.(gain, densityScale)` before each managed pass's `encode()` and triggers non-blocking lazy chunk mounting post-first-view when a new slot becomes active.
- `apps/web/src/options-drawer/life-density.ts` (`<= 600` LOC) + `life-density.test.ts`:
  - Pure persistence helpers (`readLifeDensityPreference`, `writeLifeDensityPreference`, `resolveEffectiveLifeDensity` accounting for `lowStart` and `?lifeDensity=` optional debug query param) plus compact accessible `radiogroup` control (`Life Density: Minimal | Serene | Rich`, WCAG AA contrast, `--aw-*` house-style tokens per Design 67, keyboard arrow navigation).
- `apps/web/src/options-drawer/{preferences.ts,boot.ts}` & `apps/web/src/skeleton/wire.ts`:
  - Minimal delegation hooks respecting every frozen god-file allowlist ceiling (`preferences.ts <= 1091` [cur `1083`], `boot.ts <= 1951` [cur `1950` -> net `<= +1` LOC!], `wire.ts <= 683` [cur `679` -> net `<= +4` LOC!]).
  - **Zero** additions to `RENDER_ONLY_DEFAULTS`, `SCENERY_DEFAULT_FLAGS`, or default-on `apps/web/src/flags/*.ts` files.

## Steps

1. Write unit tests first in `packages/render/src/frame/micro-ecology-director.test.ts` and `apps/web/src/options-drawer/life-density.test.ts` covering:
   - Hard per-vista cap invariants across 1,000 randomized habitat/time/altitude/ring-condition scenarios: `minimal === 0`, `serene <= 2`, `rich <= 3`.
   - Hysteresis stability (`>= 4.0 s` dwell, zero rapid toggling near habitat thresholds), smooth `1.8 s` fade curves, O'Neill Option B window-strip zeroing, and airless/wrecked ring suppression.
   - Explicit `?flags=no-<id>` mute and `?flags=<id>` pin precedence.
   - Performance budget: `<= 0.03 ms` CPU per `evaluate()` call (asserted at `10x` per Rule 9) and `0` allocations on warm calls.
   - `LifeDensityMode` persistence round-trip in `arcward.options.v1`, safe fallback on corrupt/missing storage, `lowStart` downgrade to `'minimal'`, and accessible DOM control tests (`aria-checked`, keyboard navigation).
2. Implement `packages/render/src/frame/micro-ecology-director.ts` (`<= 600` LOC) and wire minimal hooks in `pass-filter.ts`, `passes-lazy.ts`, and `renderer.ts` (strictly `<= 1867` LOC).
3. Implement `apps/web/src/options-drawer/life-density.ts` (`<= 600` LOC) and wire minimal delegation hooks into `preferences.ts` (`<= 1091`), `boot.ts` (`<= 1951`), and `wire.ts` (`<= 683`).
4. Run `pnpm --filter @arcward/render test:node`, `pnpm --filter @arcward/web test:node`, `pnpm --filter @arcward/tool-check test` (verifying `checkDefaultFlagsCeiling <= 69` and `checkMaxSourceLoc`), and `TURBO_FORCE=true pnpm check --strict`.
5. Record measured CPU timings, bundle delta (`+0 B` bare `/`), and flag count (`<= 69`) in `docs/log/YYYY-MM-DD-render-micro-ecology-serenity-director.md`.

## Definition of done

- `MicroEcologySerenityDirector` strictly enforces `minimal: 0`, `serene: <= 2` (default), `rich: <= 3` active micro-ecologies per vista with smooth fade ramps, hysteresis, and post-first-view lazy chunk mounting (`+0 B` cold-boot JS on bare `/`).
- Options -> `World & Visuals` exposes one accessible `Life Density` (`Minimal` / `Serene` / `Rich`) control persisted in `arcward.options.v1` and wired live to the render worker.
- `MAX_DEFAULT_ON_FLAGS` stays `<= 69` (`0` new default-on flags), `evaluate()` runs in `<= 0.03 ms` with `0` allocations, all frozen allowlist caps (`renderer.ts <= 1867`, `preferences.ts <= 1091`, `boot.ts <= 1951`, `wire.ts <= 683`) are respected, zero `@arcward/core` edits, and `pnpm check --strict` passes.

## Out of scope

- Upgrading the 8 individual micro-ecology passes' shaders/palettes (`render-ring-native-micro-ecologies`, `#5676`).
- Restoring `kelp-forest` and `reef-shoals` pass directories (`#5374`).
- Diegetic Horizon Pull cues (`#5678`).
