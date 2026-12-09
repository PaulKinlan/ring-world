---
id: ui-weather-hud
title: "Dormant synoptic barometer, storm-front & precipitation forecast HUD"
milestone: M3
wave: 11
package: packages/ui
owns:
  - packages/ui/src/panels/weather-hud/**
  - packages/ui/src/index.ts   # additive re-export only once unblocked (#1605)
depends_on:
  - ui-overlay
  - render-weather
critical_path: false
size: M
design:
  - 23-weather-atmosphere-water.md
  - 30-accessibility.md
  - 08-performance-and-observability.md
---

## Goal

Provide the dormant opt-in M3 synoptic weather forecast, barometer, and storm-front HUD panel behind `?flags=weather-precip` (`id: 'weather-hud'`, auto-discovered by `packages/ui/src/mount.ts` via `import.meta.glob`), strictly adding zero DOM nodes, zero injected `<style>` tags, and zero per-frame work when inactive or in Clean View (`.aw-clean`).

## Produces

Under `packages/ui/src/panels/weather-hud/`:

- `types.ts`: `WEATHER_PRECIP_HUD_EVENT` (`'arcward:weather-precip'`), `WEATHER_PRECIP_HUD_READY_EVENT` (`'arcward:weather-precip-ready'`), `WEATHER_PRECIP_HUD_ACTION_EVENT` (`'arcward:weather-precip-action'`), sanitization/clamping helpers, barometer/wind/storm-front formatting, and vacuum (`airDensity <= 0.005`) normalization.
- `panel.ts`: auto-discovered dormant `Panel` (`area: 'bottom-left'`, `order: 32`) building scoped accessible DOM (`zero innerHTML`), barometer meter (`role="meter"`), storm-front watch/warning indicator, interactive `Scan Front` & `Mute Advisories` buttons (`>= 24x24` target, `:focus-visible`, `forced-colors: active`, `prefers-reduced-motion: reduce`, `--aw-scale`), and transition-only `aria-live="polite"` announcements.
- `weather-hud.test.ts`: pure Node coverage for event normalization, clamping, formatting, vacuum rings, and action payloads.
- `weather-hud.browser.test.ts`: real Chromium coverage for discovery, dormant 0-DOM / 0-style invariants, ready handshake, contrast `>= 4.5:1`, Clean View, `measureBudget` (`< 0.15 ms` real / `1.5 ms` CI ceiling), and teardown.
