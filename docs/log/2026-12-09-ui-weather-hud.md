# 2026-12-09 — ui-weather-hud (`#1654`)

- **Tool & model:** `[antigravity gemini-flash-next]` (`render-sky` worker)
- **Issue:** `#1654` (`feat(ui/weather-hud): dormant synoptic barometer, storm-front & forecast HUD (?flags=weather-precip)`)
- **Task Spec:** `docs/tasks/ui-weather-hud.md`
- **Branch:** `antigravity/feat-ui-weather-hud`

## What I did

Implemented Wave M3-C **`ui-weather-hud`** (`?flags=weather-precip`) cleanly inside `packages/ui/src/panels/weather-hud/**` + `docs/tasks/ui-weather-hud.md`:

1. `packages/ui/src/panels/weather-hud/types.ts`:
   - Event contract (`WEATHER_PRECIP_HUD_EVENT = 'arcward:weather-precip'`, `WEATHER_PRECIP_HUD_READY_EVENT = 'arcward:weather-precip-ready'`, `WEATHER_PRECIP_HUD_ACTION_EVENT = 'arcward:weather-precip-action'`).
   - Validation, clamping, and vacuum normalization (`normalizeWeatherHudDetail`, `deriveStormSeverity`, `pressureFraction`, `formatPressureReadout`, `formatWindReadout`, `formatStormProximity`, `formatForecastBanner`).
2. `packages/ui/src/panels/weather-hud/panel.ts`:
   - Auto-discovered by `discoverPanels()` (`id: 'weather-hud'`, `area: 'bottom-left'`, `order: 32`).
   - Zero dormant footprint (`el.hidden = true`, `0` DOM nodes, `0` `<style>` tags injected, `render()` is a no-op until activated).
   - High-contrast WCAG 2.2 AA palette (`>= 4.5:1`), `forced-colors: active`, `prefers-reduced-motion: reduce`, `:focus-visible`, `>= 24x24` interactive controls (`Scan Front` & `Mute Advisories`), `--aw-scale`, Clean View (`.aw-clean`), zero `innerHTML`, and state-transition `aria-live="polite"` announcements.
3. `packages/ui/src/panels/weather-hud/{weather-hud.test.ts,weather-hud.browser.test.ts}`:
   - Pure Node validation & vacuum tests plus real Chromium discovery, dormant checks, handshake replay, contrast, media-query checks, Clean View, teardown, and Rule-9 `measureBudget` (`< 0.15 ms` real / `1.5 ms` CI ceiling).

4. `packages/ui/src/index.ts`:
   - Added alphabetical barrel re-exports for `./panels/weather-hud/types.ts` once `PR #1605` merged on `origin/main`.

## Verification & measurements

- `pnpm biome check --write packages/ui/src/index.ts packages/ui/src/panels/weather-hud/`: clean
- `pnpm --filter @arcward/ui exec vitest run --project node`: `35/35` test files (`138/138` tests) PASS (after merging `origin/main@9856fa4f`)
- `pnpm --filter @arcward/ui exec vitest run --project chromium-isolated src/panels/weather-hud/weather-hud.browser.test.ts src/a11y.browser.test.ts src/layout-overlap.browser.test.ts src/mount.browser.test.ts`: `4/4` files (`35/35` tests) PASS in `6.44 s`
  - `ui panel weather-hud`: `0.0001 ms/frame`
  - `[ui-weather-hud] update`: `0.0039 ms/update` (real budget `0.15 ms`)
- `node tools/check/src/cli.ts`: `repo checks passed: layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`
- `pnpm turbo run typecheck lint --affected`: PASS across `3` packages (`//`, `@arcward/ui`, `@arcward/web`)
- `pnpm --filter @arcward/web build`: PASS (`820 ms`)
