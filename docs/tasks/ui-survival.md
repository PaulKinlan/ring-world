---
id: ui-survival
title: "Dormant Wave M5-A exploration needs & environmental hazard HUD (?flags=survival)"
milestone: M5
wave: 18
package: packages/ui
owns:
  - packages/ui/src/panels/survival/**
  - packages/ui/src/index.ts                     # additive alphabetical re-exports after survey-callouts
depends_on:
  - core-contracts
  # Plain-data event mirror of sim-survival (#1329, PR #1336); zero @arcward/sim imports
critical_path: false
size: M
design:
  - 05-architecture.md
  - 27-survival.md
  - 30-accessibility.md
---

## Goal

Build the dormant Wave M5-A **Exploration Vitals & Hazard HUD** (`packages/ui/src/panels/survival/**`) strictly behind `?flags=survival` (`OFF` by default, zero default-page DOM, zero `<style>` injection, zero frame cost) paired with `sim-survival` (`#1329`):

- Calm, non-nagging readout of `hydration`, `nutrition`, `warmth`, `air`, and `health` (`[0..100]`) plus ambient temperature (`°C`), air density (`%`), shelter/pressurization state, and non-colour `NOMINAL` / `ADVISORY` / `WARN` / `CRIT` alert indicators.
- Active hazard badges (`dehydrated`, `hungry`, `chilled`, `hypoxia`, `overheated`, `fallImpact`, `incapacitated`) and player action triggers (`drink`, `eat`, `rest-warm`, `respawn`) over `SURVIVAL_ACTION_EVENT`.
- Full WCAG 2.2 AA (`>= 4.5:1`), `.aw-ui button.aw-survival-*` specificity-safe CSS, `0.75–2.0×` UI scale, `forced-colors: active`, `prefers-reduced-motion`, `aria-live="polite"`, `.aw-clean`, zero `innerHTML`, zero free-text inputs, zero edits to `style.ts` or `mount.browser.test.ts`.

## Definition of done

- `pnpm --filter @arcward/ui lint`, `typecheck`, Node + Chromium tests (`mount.browser.test.ts` & `layout-overlap.browser.test.ts` untouched), `node tools/check/src/cli.ts`, and `pnpm --filter @arcward/web build` pass.
- `measureBudget` dormant `< 0.01 ms` and active `< 0.15 ms`.
