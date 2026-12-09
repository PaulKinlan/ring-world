# 2026-12-09 — `?flags=weather` Synoptic Weather HUD & Rainfall/Thunder Audio Bridge (#1369)

- **Agent:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Issue:** Closes #1369 (`docs/tasks/worldgen-weather.md`, `docs/design/23-weather-atmosphere-water.md`)
- **Branch:** `antigravity/feat-web-weather-flag`

## Summary

Wired the canonical `?flags=weather` feature flag into `apps/web` behind a lazy dynamic import (zero default startup bundle/CPU cost), connecting `@arcward/worldgen`'s deterministic synoptic weather field directly to `@arcward/audio`'s procedural rainfall & 343 m/s speed-of-sound delayed thunder worklet (`#1189` / PR `#1292`):

- **`apps/web/src/flags/weather.ts`**: Auto-discovered `?flags=weather` feature flag lazily importing `../weather/boot.ts` with race-safe immediate/deferred teardown.
- **`apps/web/src/weather/boot.ts`**:
  - Polls `@arcward/worldgen`'s `weatherInto(ctx, pos, timeS, scratch)` at 2 Hz using a reused `WeatherSample` scratch struct, synced to `app.spec`, `app.onRingChange`, and `app.readCurrentView()` / `app.readLiveView()`.
  - Unlocks `@arcward/audio`'s `startWeatherAudio` cleanly on first user gesture, streams unmodified surface `spec.atmosphere.density` + `airThicknessM` + `heightM` + `rainIntensity` + `submerged` (`pos.h < waterLevelM`) without altitude double-attenuation (`#1131` invariant), and triggers speed-of-sound delayed `scheduleThunder(...)` during active convective rain storms (`precipRate >= 0.35`, `stormCellDistM <= MAX_THUNDER_DISTANCE_M`).
  - Mounts a compact, Clean-View-respecting (`.aw-weather-pill[hidden], .aw-clean .aw-weather-pill, body:has(.aw-ui.aw-clean) .aw-weather-pill`), WCAG-focus-visible Weather Telemetry pill (`Shift+W` guarded against editable inputs, open modals, modifiers, repeats, and Clean View) with a separate `aria-live="polite"` thunder-caption slot updated only on arriving thunderclaps (no 2 Hz screen-reader spam) and an interactive `Trigger Distant Strike` button. Zero `innerHTML`.
  - Emits typed `arcward:weather` `CustomEvent<WeatherHudSnapshot>` events and guarantees idempotent teardown in `stop()`.
- **`apps/web/src/flags/weather.test.ts`** & **`apps/web/src/weather/boot.test.ts`**: 6 unit & `@arcward/perfkit` `measureBudget` tests.

## Verification & Measurements

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions`)
- `pnpm --filter @arcward/web typecheck`: PASS (browser + node, 0 errors)
- `pnpm --filter @arcward/web lint`: PASS (`biome check .`, 245 files, 0 issues)
- `pnpm --filter @arcward/web build`: PASS (`vite build`, `851 ms`)
- `pnpm --filter @arcward/web exec vitest run src/flags/weather.test.ts src/weather/boot.test.ts`: PASS (**2/2 files, 6/6 tests**)
  - Synoptic weather poll: **`3.7 us/poll`** (`0.0037 ms/poll`, runner factor `1.00`, budget `< 0.5 ms/poll`, 10× CI guard `< 5.0 ms/poll`)
