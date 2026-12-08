---
id: ui-polish
title: "Overlay polish: interaction fixes, clean view, WCAG 2.2 AA contrast and responsive layout"
milestone: M1.5
wave: 3
package: packages/ui
owns:
  - packages/ui/src/style.ts
  - packages/ui/src/mount.ts
  - packages/ui/src/types.ts
  - packages/ui/src/dom.ts
  - packages/ui/src/format.ts
  - packages/ui/src/mount.browser.test.ts
  - packages/ui/src/panels/ring-picker/**
  - packages/ui/src/panels/time/**
  - packages/ui/src/panels/mode/**
  - packages/ui/src/panels/share/**
  - packages/ui/src/panels/perf-hud/**
  - packages/ui/src/panels/errors/**
  - packages/ui/workbench/**
depends_on: [ui-overlay]
critical_path: false
size: M
design: [05-architecture.md, 08-performance-and-observability.md, 30-accessibility.md]
---

## Goal

Harden the M1 HTML overlay (`@arcward/ui`) for real play over bright skies and narrow
viewports: fix pointer and DOM-churn bugs found in `time` and `perf-hud`, streamline the
chrome (`ring-picker`, `share`, collapsible panels, and `H` clean-view toggle), and raise
contrast, scaling, and non-colour status indicators to WCAG 2.2 AA (30).

## Consumes

Existing `UiApi`, `UiHandle`, `UiState`, `mountUi`, and panel discovery from `ui-overlay`
(kept 100% backwards-compatible); `FRAME_BUDGET_MS` from `core`; `formatAddress` and
`randomRingName` from `address`; `obs` from `obs-client`. Never writes any ring class name
in `packages/ui`, never edits `packages/core`, and never touches
`packages/ui/src/panels/survey-readout/**` (owned by `survey-pointer`).

## Produces

Backwards-compatible updates inside `@arcward/ui` (`mountUi`, `UiApi`, `UiHandle` remain
unchanged for callers; additive optional hooks only if needed):

- `panels/time`: pointer-capture slider drag handling (`setPointerCapture`, `pointerup`,
  `pointercancel`, `lostpointercapture`, `blur`) so releasing outside the `<input>` never
  leaves game-driven slider updates frozen.
- `panels/perf-hud`: keyed DOM row reuse for metric bars (preserving native hover `title`
  tooltips and cutting per-update allocations) plus non-colour budget status indicators
  (`OK` / `WARN` / `OVER` badge/symbol with accessible label) per 30-accessibility.
- `panels/ring-picker`: removes the redundant `Class` row from the facts `<dl>` (the
  selector already displays it) and adds a collapsible header toggle.
- `panels/time`: adds a collapsible header toggle so players can tuck time controls out of
  the way without hiding the whole HUD.
- `panels/share`: crisp floating action pill (no double-boxed card) that expands cleanly
  when the fallback read-only link input is shown.
- `mount.ts`: `H` keyboard shortcut to toggle clean view (hides the overlay panels into a
  compact restore pill; ignored inside text inputs, textareas, and selects, and respects
  the overlay focus boundary).
- `style.ts`: stronger dark scrim readable over bright horizon/sky, WCAG 2.2 AA contrast
  for `--aw-dim` (>= 4.5:1) and non-text UI boundaries (>= 3:1), refined glassmorphic
  hairlines and custom range tracks/thumbs, `--aw-scale` scaling hook (`0.75`–`2.0`),
  `@media (prefers-contrast: more)`, `@media (forced-colors: active)`, and narrow-viewport
  compaction (`@media (max-width: 820px)`).
- `workbench/`: updated workbench scenes and refreshed `workbench/screenshots/*.jpg`
  covering dev, release, narrow, bright-sky, and collapsed/clean-view states.

## Steps

1. Write browser regression tests first for:
   - `time`: pointer release outside `<input>` (and `pointercancel` / `blur`) resumes
     game-driven slider updates.
   - `perf-hud`: bar DOM node identity persists across consecutive updates and every bar
     row exposes a non-colour budget status indicator (`OK`, `WARN`, `OVER`) with an
     accessible label.
   - `ring-picker`: facts `<dl>` omits the duplicate `Class` entry; collapsible toggle
     hides/shows body with `aria-expanded`.
   - `share`: pill layout and fallback input expansion.
   - `mount`: `H` toggles clean view into a keyboard-reachable restore pill and is ignored
     while typing in text inputs or selects; keyboard Tab check still passes.
2. Implement the interaction fixes, panel streamlining, clean-view toggle, and CSS
   contrast/scaling/responsive upgrades.
3. Run `pnpm test ui` and `pnpm check`; verify budgets (< 1 ms/frame total, < 0.2 ms per
   panel per frame) and record measurements in `docs/log/2026-12-08-ui-polish.md`.
4. Retake `packages/ui/workbench/screenshots/*.jpg` (including bright-sky, narrow, and
   collapsed views) and inspect every screenshot visually.

## Definition of done

All Node and Chromium tests pass (`pnpm test ui`, `pnpm check`); no ring class names in
`packages/ui`; `packages/ui/src/panels/survey-readout/**` untouched; `UiApi`/`UiHandle`
100% backwards-compatible; measured frame cost under 1 ms/frame total and under 0.2 ms
per panel per frame; refreshed screenshots committed and visually inspected. Once
`walking-skeleton` has merged (`docs/tasks/README.md`), also switched on in the deployed
page behind `?flags=ui-polish` (`apps/web/src/flags/ui-polish.ts`) and checked on the
Cloudflare preview URL before marking the task complete.

## Out of scope

First-light onboarding hints, survey reticle, telemetry opt-out notice, and automated
axe-core accessibility scans (`ui-onboarding-and-privacy`); survey readout content
(`survey-pointer`); switching the HUD onto `@arcward/core` shared metric constants (done
separately once the contract PR merges); HTML-in-canvas, atlas, and photo mode (later).
