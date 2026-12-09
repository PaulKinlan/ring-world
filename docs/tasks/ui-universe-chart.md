---
id: ui-universe-chart
title: "Dormant Wave M6-B discovered-universe star chart & Builders' Gate jump selector (?flags=system-space)"
milestone: M6
wave: 21
package: packages/ui
owns:
  - packages/ui/src/panels/universe-chart/**
  - packages/ui/src/index.ts                     # additive alphabetical re-exports after transit-ride
depends_on:
  - core-contracts
critical_path: false
size: M
design:
  - 05-architecture.md
  - 29-leaving-the-ring.md
  - 30-accessibility.md
---

## Goal

Build the dormant Wave M6-B **Discovered Universe Star Chart & Builders' Gate Jump Selector** panel (`packages/ui/src/panels/universe-chart/**`) strictly behind `?flags=system-space` (`OFF` by default, zero default-page DOM, zero `<style>` injection, zero frame cost):

- Compact bottom-left launcher + system-flight telemetry pill (`System` / `Whole-Ring Reveal`, rim launch velocity / distance from star `AU`, `Open Star Chart` & `Return to Rim Port` buttons).
- Accessible `<dialog>` featuring a deterministic zero-`innerHTML` `<svg>` constellation star chart plotting discovered star systems (star class, ring class, coordinate `[x, y]`, linked Builders' Gates, current system pin) + non-colour shape/glyph markers (`circle`, `diamond`, `ring-gate`).
- Inter-ring destination inspector showing gate/jump-drive readiness, ring address, distance (`ly`), star class, ring class, `Board Gate Jump` / `Engage Jump Drive` / `Launch From Rim Port` actions (`UNIVERSE_CHART_ACTION_EVENT`).
- Strictly dormant (`< 0.01 ms` dormant, `< 0.15 ms` active `measureBudget`), WCAG 2.2 AA (`>= 4.5:1`), `.aw-ui button.aw-uchart-*`, `0.75–2.0×`, `forced-colors: active`, `aria-live="polite"`, `.aw-clean`, zero `innerHTML`, zero free-text inputs, zero edits to `style.ts` or `mount.browser.test.ts`.
