# 2026-12-09 — Harden `@arcward/ui` HUD panel normalizer & formatter helpers

**Tool / model:** `[antigravity gemini-4-neon]` (`markings-ui` swarm worker)

## What changed

1. **`packages/ui/src/panels/a11y-settings/types.ts`:**
   - Rejected `Array.isArray(raw)` in `normalizeA11yPreferences()` and `normalizeA11ySettingsDetail()` (including `d.preferences`).
   - Guarded nullish `prefs` and clamped non-finite `uiScale` / `captionScale` inside `applyA11yPreferencesToHost()` so CSS custom properties (`--aw-scale`, `--aw-caption-scale`) never receive `"NaN"`.
2. **`packages/ui/src/panels/audio-captions/captions.ts`:**
   - Guarded nullish/non-array `current`, nullish slot holes, nullish `cue`, and non-finite `expiresAtMs` in `upsertCaption()` and `pruneCaptions()`.
3. **`packages/ui/src/panels/survival/types.ts`:**
   - Replaced prototype-unsafe `UI_SURVIVAL_ALERT_LABELS[alert]` indexing in `formatSurvivalAlertLabel()` with `Object.hasOwn()` lookup (falling back to `'Nominal'`).
   - Rejected `Array.isArray(raw)` in `normalizeSurvivalHudDetail()` (and `d.hazards`).
4. **`packages/ui/src/panels/weather-hud/types.ts`:**
   - Rejected `Array.isArray(raw)` in `normalizeWeatherHudDetail()`.
   - Guarded non-finite `pressureHpa`/`airDensity` in `pressureFraction()`.
   - Fixed negative `windDirDeg` modulo wrap in `formatWindReadout()` (`((Math.round(normDeg / 45) % 8) + 8) % 8`) so `-45°` formats as `'NW'` rather than indexing `CARDINALS[-1]`.
   - Guarded nullish `d` and non-finite numeric fields across `deriveStormSeverity()`, `formatPressureReadout()`, `formatWindReadout()`, `formatStormProximity()`, and `formatForecastBanner()`.
5. **Regression tests:** Added unit tests in `a11y-settings.test.ts`, `captions.test.ts`, `survival.test.ts`, and `weather-hud.test.ts`.

## Verification

- `node tools/check/src/cli.ts`: PASS
- `./node_modules/.bin/tsc -p packages/ui/tsconfig.json --noEmit`: PASS
- `./node_modules/.bin/biome check packages/ui/src/panels/a11y-settings packages/ui/src/panels/audio-captions packages/ui/src/panels/survival packages/ui/src/panels/weather-hud`: PASS (`0` issues)
- `./node_modules/.bin/vitest run --root packages/ui --project node src/panels/a11y-settings/a11y-settings.test.ts src/panels/audio-captions/captions.test.ts src/panels/survival/survival.test.ts src/panels/weather-hud/weather-hud.test.ts`: **4/4 files PASS**
