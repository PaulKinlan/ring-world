---
id: ui-caves-hud
title: "Dormant Wave M3-D subterranean depth, skylight shaft, flooded-chamber & suit-headlamp HUD (?flags=caves-lighting)"
milestone: M3
wave: 18
package: packages/ui
owns:
  - packages/ui/src/panels/caves-hud/**
  - packages/ui/src/index.ts   # additive re-export only once unblocked (#1605)
depends_on:
  - ui-overlay
  - render-caves-lighting
critical_path: false
size: M
design:
  - 16-caves-and-underground.md
  - 30-accessibility.md
  - 08-performance-and-observability.md
---

## Goal

Provide the dormant opt-in M3-D cave exploration & subterranean lighting HUD behind
`?flags=caves-lighting` (`id: 'caves-hud'`, auto-discovered by `packages/ui/src/mount.ts` via
`import.meta.glob`), showing underground depth (`m` below surface), enclosure %, nearest
skylight/starwell shaft distance & kind (`sinkhole | cavern-mouth | starwell | chamber`),
flooded-chamber depth warning, and interactive `Shift+C` suit-headlamp toggle.

Strictly adds `0` DOM nodes, `0` injected `<style>` tags, and `0` per-frame work while above
ground or dormant (`active: false` / `visible: false`), and respects `.aw-clean`, WCAG 2.2 AA
contrast (`>= 4.5:1`), `forced-colors: active`, `prefers-reduced-motion: reduce`, `--aw-scale`,
and zero `innerHTML`.

## Produces

Under `packages/ui/src/panels/caves-hud/`:
- `types.ts`: `CAVES_HUD_EVENT = 'arcward:caves-hud'`, `CAVES_HUD_READY_EVENT = 'arcward:caves-hud-ready'`, `CAVES_HUD_ACTION_EVENT = 'arcward:caves-hud-action'`, `FLOODED_CHAMBER_THRESHOLD_M`, payload sanitization/clamping (`normalizeCavesHudDetail`, `deriveCaveHazard`, `formatCaveDepthReadout`, `formatShaftDistance`, `formatChamberSummary`).
- `panel.ts`: auto-discovered dormant `Panel` (`area: 'bottom-left'`, `order: 35`), scoped high-contrast enclosure meter (`role="meter"`), flooded-chamber & low-headlamp alert badges, `Toggle Headlamp` & `Ping Shaft` interactive controls (`>= 24x24`, `:focus-visible`, `forced-colors`, `prefers-reduced-motion`, `--aw-scale`), and transition-only `aria-live="polite"` announcements.
- `caves-hud.test.ts`: pure Node sanitization, clamping, formatting, and action checks.
- `caves-hud.browser.test.ts`: real Chromium discovery, dormant checks, handshake replay, contrast `>= 4.5:1`, Clean View, `measureBudget` (`< 0.15 ms` real / `1.5 ms` CI ceiling), and teardown.
