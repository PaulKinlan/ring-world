---
id: ui-a11y-settings
title: "Dormant Accessibility & Comfort settings panel (?flags=a11y-settings)"
milestone: M4
wave: 18
package: packages/ui
owns:
  - packages/ui/src/panels/a11y-settings/**
  - packages/ui/src/index.ts                     # additive alphabetical re-exports before artifacts
depends_on:
  - core-contracts
critical_path: false
size: M
design:
  - 05-architecture.md
  - 30-accessibility.md
---

## Goal

Build the dormant **Accessibility & Comfort Settings** HUD panel (`packages/ui/src/panels/a11y-settings/**`) behind `?flags=a11y-settings` (`OFF` by default, zero default-page DOM, zero `<style>` injection, zero frame cost) implementing the player-facing controls from `docs/design/30-accessibility.md`:

- UI Scaling (`75%–200%`, applied cleanly via `--aw-scale` on `.aw-ui` without editing `style.ts`).
- High-Contrast / Scrim Boost toggle (`--aw-bg-alpha: 0.96`, brighter hairlines & `--aw-dim` on `.aw-ui`, removable cleanly on reset).
- Reduced Motion toggle + Soften Flashes (`< 3 Hz`) toggle.
- Caption Text Size slider (`85%–175%` via `--aw-caption-scale`).
- Mono Audio toggle + Ambience / Effects / UI channel level sliders (`0%–100%`).
- `localStorage` persistence (`arcward.a11y.v1`) guarded against private-browsing `SecurityError`/`QuotaExceededError`, emitting `A11Y_SETTINGS_CHANGE_EVENT` for live runtime subscribers.

## Definition of done

- `pnpm --filter @arcward/ui lint`, `typecheck`, Node + Chromium tests (`mount.browser.test.ts` & `layout-overlap.browser.test.ts` untouched), `node tools/check/src/cli.ts`, and `pnpm --filter @arcward/web build` pass.
- `measureBudget` dormant `< 0.01 ms` and active `< 0.15 ms`; WCAG 2.2 AA contrast `>= 4.5:1`, `.aw-ui button.aw-a11y-*` specificity-safe CSS, `forced-colors: active`, `.aw-clean` suppression, zero `innerHTML`, zero free-text inputs.
