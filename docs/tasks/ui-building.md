---
id: ui-building
title: "Dormant Wave M4-C 5-part snap-grid builder palette & shelter status HUD (?flags=building)"
milestone: M4
wave: 20
package: packages/ui
owns:
  - packages/ui/src/panels/building/**
  - packages/ui/src/index.ts                     # additive alphabetical re-exports before cairns
depends_on:
  - core-contracts
critical_path: false
size: M
design:
  - 05-architecture.md
  - 10-digging-and-building.md
  - 30-accessibility.md
---

## Goal

Build the dormant Wave M4-C **Modular Building Palette & Shelter Status** HUD panel (`packages/ui/src/panels/building/**`) strictly behind `?flags=building` (`OFF` by default, zero default-page DOM, zero `<style>` injection, zero frame cost) paired with `sim-building` (`#1370`):

- 5-part snap-grid palette (`timber-beam`, `stone-wall`, `roof-slate`, `alloy-strut`, `shelter-beacon`) with non-colour structural icons/tags, `Rotate +90°` control (`0° / 90° / 180° / 270°`), `Snap Grid (2.0 m / 1.5 m)` toggle, placement validity status (`READY` vs reason), `Place Part`, and `Remove Nearest` actions (`BUILDING_ACTION_EVENT`).
- Live Enclosed Shelter readout (`Sheltered` vs `Open`, wall/roof counts, part capacity `count / 512`).
- Strictly dormant (`< 0.01 ms` dormant, `< 0.15 ms` active `measureBudget`), WCAG 2.2 AA (`>= 4.5:1`), `.aw-ui button.aw-bld-*`, `forced-colors: active`, `0.75–2.0×` scaling, `aria-live="polite"`, `.aw-clean`, zero `innerHTML`, zero free-text inputs, zero edits to `style.ts` or `mount.browser.test.ts`.
