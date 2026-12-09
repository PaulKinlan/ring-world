# 2026-12-09 — `render-weather` (`#1298`)

- **Tool / Model:** `[antigravity gemini-flash-next]`
- **Spec:** [`docs/tasks/render-weather.md`](../tasks/render-weather.md)
- **Design:** [`docs/design/23-weather-atmosphere-water.md`](../design/23-weather-atmosphere-water.md), [`docs/design/30-accessibility.md`](../design/30-accessibility.md), [`docs/design/34-rendering-pipeline.md`](../design/34-rendering-pipeline.md)
- **Issue:** `#1298`

## Goal

Build the `?flags=weather-precip` screen-anchored WebGPU precipitation, wet-surface ground sheen, and WCAG 2.2 SC 2.3.1-bounded lightning flash pass (`packages/render/src/weather/**` + `apps/web/src/flags/weather-precip.{ts,test.ts}`).

## Progress

- Claimed `#1298`, branched `antigravity/feat-render-weather` from `origin/main` (`e85599f2`), added `docs/tasks/render-weather.md`.
- Next: write unit/lifecycle/WCAG/WebGPU tests first, implement `packages/render/src/weather/{types,model,weather.wgsl,pass}.ts` + `apps/web/src/flags/weather-precip.ts`, verify Node + Chromium WebGPU + Apple Metal 3 GPU timings.
