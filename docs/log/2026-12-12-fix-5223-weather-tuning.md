# 2026-12-12 — Tone down weather effects, gate by cloud altitude, and disable cloud-virga by default (#5223)

- **Agent:** Antigravity (Gemini)
- **Issue:** #5223
- **Branch:** `antigravity/fix-5223-weather-tuning`

## Summary

Addressed Paul's live screenshot feedback (`h = 3.1 km`, calm night air) where oversized snow particles and blocky floating `cloud-virga` curtains obscured the scene.

## Changes

- `packages/render/src/weather/model.ts`:
  - Added `PRECIP_CLOUD_TOP_START_M = 1_800` and `PRECIP_CLOUD_TOP_END_M = 3_200` smooth altitude attenuation so airborne flight above the cloud deck stays clear of snow/rain (unless overridden via debug override).
  - Lowered analytical `nightBoost` (`0.25 -> 0.08`) and raised precipitation onset (`rawDrive > 0.74`, was `0.62`) so calm night skies aren't constantly snowing.
- `packages/render/src/weather/weather.wgsl`:
  - Shrank snow disc radius (`0.11` vs `0.16`) and tightened snow cell scales (`54×30`..`156×88` vs `26×15`..`92×48`).
  - Added `nightDim = 0.28 + 0.72 * sunVis`, lowered max flake/streak opacity (`0.32`/`0.34`, alpha scale `0.46`/`0.45`), and softened coupled storm-front darkening (`0.22` max).
- `packages/render/src/cloud-virga/cloud-virga.wgsl`:
  - Softened lateral fade (`0.42..0.58`), lowered night brightness floor (`0.32 -> 0.06`), and scaled alpha down so opt-in `?flags=cloud-virga` blends naturally.
- `apps/web/src/skeleton/scenery-defaults.ts`:
  - Removed `'cloud-virga'` from `SCENERY_DEFAULT_FLAGS` (still available via `?flags=cloud-virga`).
- `docs/decisions/2026-12-12-calm-weather-and-virga-default-off.md`: Recorded Paul's accepted decision.
- `packages/render/src/weather/weather.test.ts`: Updated snow early-out guard and added altitude gating tests at `3,100 m` and `3,300 m`.

## Checks

- Verified `@arcward/render` weather & cloud-virga unit + browser tests and full `pnpm check` (recorded on PR comment).
