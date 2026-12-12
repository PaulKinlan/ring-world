# 2026-12-11 — `fix-5223-weather-cloud-altitude-virga` (`#5223`)

**Agent:** `[antigravity gemini]` (`render-sky`)
**Issue:** `#5223` (`render/weather: tone down over-the-top snow/rain effects, gate by cloud altitude, and disable cloud-virga by default`)
**Status:** In progress (Draft PR staged off-GPU; strictly disjoint from `PR #5237` `#5000`).

## What was changed

- `packages/render/src/weather/model.ts`: added cloud-deck altitude precipitation attenuation (`CLOUD_PRECIP_FADE_START_M = 1_800`, `CLOUD_PRECIP_CEILING_M = 2_500`, scaled proportionally on closed O'Neill cylinders by `radiusM / 6_250`) so both ground samples and analytical storms shut off cleanly (`precipRate === 0`) above the cloud deck (e.g. `h = 3.1 km`); removed the artificial `nightBoost = 0.25` storm surge in analytical fallback so calm nights stay calm.
- `packages/render/src/weather/weather.wgsl`: shrank and softened snow (`r0 <= 0.22`, radius `0.09`, tightened 4-layer scales `(38,22)..(116,64)`, `0.34` cap / `0.48` alpha) and rain particles (`r0 <= 0.30`, half-width `0.038`, `0.38` cap / `0.45` alpha), and dimmed precipitation luminance & alpha cleanly at night (`precipLight` / `nightAlphaScale` driven by `sunVis` + `flash`).
- `packages/render/src/cloud-virga/pass.ts` + `cloud-virga.wgsl`: removed the `0.18` minimum ambient floor (`u[3] = clamp(skyLight * (0.15 + 0.85 * skyLight), 0, 1)`) and `0.32` shader brightness floor, gated virga visibility smoothly to `0` in dark night (`nightVisibility`), and softened horizontal/top curtain profiles (`hEdge * hEdge`).
- `apps/web/src/skeleton/scenery-defaults.ts`, `scenery-defaults.test.ts`, `wire.test.ts`, `README.md` (`flags:doc`), `docs/decisions/2026-12-12-cloud-virga-opt-in.md`: removed `'cloud-virga'` from `SCENERY_DEFAULT_FLAGS` (still opt-in via `?flags=cloud-virga`).

## Checks & measurements

- Pending off-GPU checks and `[chromium-slot]` WebGPU `weather` + `cloud-virga` tests.
