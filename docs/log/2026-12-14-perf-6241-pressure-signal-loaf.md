# Perf Log: Queue `web-pressure-signal` Chunk Flags & Trim `first-light` Sync Boot Scan (#6241)

**Issue:** #6241
**Author:** `[antigravity render-terrain]`
**Branch:** `antigravity/perf-6241-pressure-signal-loaf`

## Root Cause (24h Prod LoAF #2: `web-pressure-signal-*.js`)

Live 24h prod telemetry identified `assets/web-pressure-signal-*.js` (`import.then`) as the **#2 main-thread Long Animation Frame offender** (`28` LoAFs, `1,833 ms` total blocking, `maxMs: 378 ms`):

1. **Un-queued 13-flag cascade inside `assets/web-pressure-signal-*.js`:** Rolldown bundles 25 flags into `web-pressure-signal-*.js`. Thirteen active boot-path flags in that shared chunk still used raw `void import(...).then(...)` instead of `mountLazyFlag(...)` (`apps/web/src/skeleton/frame-yield.ts`), firing simultaneously in a single `import.then` microtask turn:
   - `a11y-settings.ts`
   - `app-atlas-store.ts`
   - `compat-request.ts`
   - `contextual-hud.ts`
   - `controls-guide.ts` (explicit & bare stub)
   - `crash-replay.ts`
   - `first-light.ts`
   - `gamepad-haptics.ts`
   - `keyboard-lock.ts`
   - `live-presence.ts` (explicit & bare stub)
   - `photo-mode.ts` (explicit & bare stub)
   - `ui-adaptive-scrim.ts`
   - `web-pressure-signal.ts`
2. **Unconditional 81-tile worldgen scan in `first-light` arrival boot:** Inside `first-light.ts`'s synchronous mount, `attachFirstLight` (`apps/web/src/first-light/boot.ts`) unconditionally initialized `sharedMainRingContext(spec)` and called `pickFirstLightTarget(spec, ctx, pos)` (`apps/web/src/first-light/targets.ts`), which scanned all `(-4..+4)^2 = 81` `modelSitesFor` tiles plus `featuresNear(ctx, pos, 1800)` even when hero landmarks already beat every model-site / feature candidate or when explicit URL flags (`?sector=` / `?look=`) disabled arrival framing.

## Changes

- Routed all 13 `web-pressure-signal-*.js` chunk flags above through `mountLazyFlag(...)` (preserving `isStopped` / cleanup, early `app-atlas-store` channel buffering, `controls-guide` / `photo-mode` `reportLazyImportError` reporting, `gamepad-haptics` / `keyboard-lock` wake loading reset, and `priority: 'high'` for explicit URL flags).
- Added exact branch-and-bound pruning and nearest-first tile ordering in `apps/web/src/first-light/targets.ts` (`MAX_MODEL_SITE_BASE_RANK`, `MAX_WORLDGEN_FEATURE_RANK`, modular AABB tile distance checks) so outer `modelSitesFor` tiles and `featuresNear` are skipped whenever higher-ranked hero/model candidates already clear their mathematical upper bound.
- Skipped `sharedMainRingContext` + `pickFirstLightTarget` initialization in `apps/web/src/first-light/boot.ts` when explicit arrival view (`?sector=` / `?look=`) or `keepView` disables arrival framing (`willFrameArrival === false`).
- Added deterministic tests in `apps/web/src/flags/web-pressure-signal-loaf.test.ts`.

## Verification & Measurements

- **Node unit tests (`11` suites, `75/75` passed):**
  - `src/flags/web-pressure-signal-loaf.test.ts` (`3/3`), `src/flags/first-light.test.ts`, `src/first-light/first-light.test.ts`, `src/flags/a11y-settings.test.ts`, `src/flags/app-atlas-store.test.ts`, `src/flags/crash-replay.test.ts`, `src/flags/defer-slice-2c.test.ts`, `src/contextual-hud/boot.test.ts`, `src/controls-guide/controls-guide.test.ts`, `src/immersion/immersion.test.ts`, `src/photo-mode/photo-mode.test.ts`.
  - Measured `pickFirstLightTarget` (`amber-reach`, `1800 m` radius):
    - `small`: `cold=8.99 ms`, `warm=0.40 ms` (`feature:canyon` fallback).
    - `great`: `cold=11.60 ms`, `warm=0.07 ms` (`hero-landmark:spire`, skipping all 81 `modelSitesFor` tiles and `featuresNear`).
    - Explicit `?sector=` / `?look=`: `getRingContext` called `0` times.
- **`@arcward/web` production build:** `vite build` clean (`dist/assets/web-pressure-signal-DWuffYt5.js`, `30.86 kB`); all 13 boot-path chunk flags verified routed through `mountLazyFlag`.
- Stage 1 off-GPU check (`pnpm check --strict --browser=none`) run on latest commit and posted on PR #6242.
