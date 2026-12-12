# 2026-12-12. Tone down weather precipitation and disable cloud-virga by default

- Status: accepted
- Date: 2026-12-12
- Decided by: Paul (2026-12-12)

## Context

Live screenshots at `h = 3.1 km` in calm night air showed two visual problems on bare `/`:
1. `WeatherPass` (`packages/render/src/weather/weather.wgsl`, `model.ts`) drew oversized blurry white snowflakes across the entire viewport at `h = 3.1 km` (it never attenuated above the cloud deck and stayed bright white at night).
2. `CloudVirgaPass` (`packages/render/src/cloud-virga/cloud-virga.wgsl`, enabled in `SCENERY_DEFAULT_FLAGS`) drew bright, boxy vertical billboards hanging in mid-air even at night (`brightness` floor `0.32`).

## Decision

- Attenuate precipitation cleanly above the cloud deck (`1,800–3,200 m`), raise the analytical precipitation threshold and lower `nightBoost`, shrink and soften snow/rain particles, and dim precipitation at night (`0.28 + 0.72 * sunVis`).
- Remove `cloud-virga` from `SCENERY_DEFAULT_FLAGS` (remains opt-in via `?flags=cloud-virga` / Flag Hub), and soften its lateral fade, alpha, and night brightness floor (`0.06`).

## Consequences

- High-altitude flight (`>= 3.2 km`) stays clear of screen-anchored snow and rain.
- Night skies and calm air are no longer obscured by glowing white snowballs or boxy floating rain shafts.
