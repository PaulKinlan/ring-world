---
id: ui-gear
title: "Dormant Wave M5-C Gear progression & station repair HUD (?flags=survival)"
milestone: M5
wave: 24
package: packages/ui
issue: 1439
owns:
  - docs/tasks/ui-gear.md
  - docs/log/2026-12-09-ui-gear.md
  - packages/ui/src/panels/gear/**
  - packages/ui/src/index.ts
depends_on:
  - ui-overlay
  - ui-survival
critical_path: false
size: M
design:
  - 13-fast-travel.md
  - 27-survival.md
  - 30-accessibility.md
needs_gpu: no
---

## Goal

Provide an opt-in, strictly dormant Wave M5-C Gear Progression & Station Repair HUD panel (`?flags=survival`, `GEAR_FLAG = 'survival'`) paired with `@arcward/sim`'s `sim-gear` (`#1422`, `PR #1424`), showing active survey lens, suit tier & environmental protections, deployed shelter beacons (`<= 16`), and light/transit relay repairs.

## Design Requirements

1. **Strict dormancy (`0` idle cost):**
   - Starts with `el.hidden = true`, `0` DOM nodes inside the panel root, `0` `<style>` injection, and `0` per-frame work until activated via `GEAR_HUD_EVENT` (`arcward:gear`, `active: true`).
2. **Sim-gear contract alignment (`#1422`):**
   - Uses `GEAR_FLAG = 'survival'`, `GEAR_HUD_EVENT = 'arcward:gear'`, `GEAR_READY_EVENT = 'arcward:gear-ready'`, `GEAR_ACTION_EVENT = 'arcward:gear-action'`.
   - Emits `GearActionDetail` on `document` across all gear actions (`unlock-lens`, `select-lens`, `unlock-suit`, `equip-suit`, `deploy-beacon`, `activate-beacon`, `repair-light-relay`).
   - Displays all 4 survey lenses (`standard`, `long-range`, `script-decoder`, `thermal-scanner`), all 3 suit tiers (`none`, `climbing-rig`, `pressurized-rim-suit`), up to `MAX_DEPLOYED_BEACONS = 16` shelter beacons, and artificial light/transit relay counts.
3. **Accessibility & isolation (`docs/design/30-accessibility.md`):**
   - Solid WCAG 2.2 AA palette (`>= 4.5:1` contrast) across pill trigger, dialog modal, cards, and active/inactive controls.
   - `.aw-ui button.aw-gear-*` selector specificity overrides `.aw-ui button`.
   - Supports `0.75-2.0x` `--aw-scale` scaling and `@media (forced-colors: active)`.
   - Zero `innerHTML`, zero free-text URL/station inputs, zero edits to `packages/core`, `packages/sim`, `pnpm-lock.yaml`, `packages/ui/src/style.ts`, `packages/ui/src/mount.ts`, or `packages/ui/src/mount.browser.test.ts`.

## Definition of done

- `node tools/check/src/cli.ts`, `biome check`, `@arcward/ui` `typecheck`, Node unit tests, and Chromium tests (`gear`, `a11y`, `layout-overlap`) pass.
- Dormant update cost `<= 0.02 ms` (`<= 0.20 ms` Rule-9 CI ceiling); active update cost `<= 0.20 ms` (`<= 2.0 ms` Rule-9 CI ceiling).
- Logged in `docs/log/2026-12-09-ui-gear.md`.
