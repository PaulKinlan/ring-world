---
id: ui-transit-overlay
title: "Under-floor tube & rim-wall station selector and compressed-ride journey HUD (#1322)"
milestone: M4
wave: 18
package: packages/ui
owns:
  - packages/ui/src/panels/transit-ride/**
  - packages/ui/src/index.ts                     # additive alphabetical re-exports after thermals
depends_on:
  - core-contracts
  # Consumes plain-data contracts compatible with worldgen-transit (#1262) & sim-transit (#1303)
critical_path: false
size: M
design:
  - 05-architecture.md
  - 13-fast-travel.md
  - 30-accessibility.md
---

## Goal

Build the dormant Wave M4-A **Transit Network & Compressed Ride** HUD panel (`packages/ui/src/panels/transit-ride/**`) behind `?flags=transit` (`OFF` by default, zero default-page DOM, zero `<style>` injection, zero frame cost) providing:

- An under-floor tube & rim-wall station selector `<dialog>` showing unlocked vs. locked stations (`surface-hub`, `buried-undercroft`, `rim-terminal`), spinward/anti-spinward direction, compressed ride duration (`8–22 s`), and segment health (`intact`, `degraded`, `broken`) with non-colour badges and safe procedural SVG route schematic.
- A live compressed-ride journey HUD displaying current phase (`boarding`, `tube-cruise`, `rim-ascend`, `rim-cruise`, `arriving`), progress & ETA, shadow-square flicker gauge clamped strictly below WCAG 2.2 AA `3 Hz` flash limit (`<= 2.5 Hz`, softening to smooth fade under `prefers-reduced-motion`), and `0.00 g · Weightless` rim-terminal indicator.
- Complete accessibility: WCAG 2.2 AA contrast `>= 4.5:1`, `.aw-ui button.aw-transit-*` specificity-safe controls, `0.75–2.0×` `--aw-scale`, `forced-colors: active`, Escape focus restoration, `aria-live="polite"` phase updates, `.aw-clean` suppression, zero `innerHTML`, and zero free-text inputs.

## Consumes

- Plain-data event contracts matching `worldgen-transit` (`#1262`) & `sim-transit` (`#1303`) sent over `TRANSIT_RIDE_EVENT` (zero direct `@arcward/worldgen` or `@arcward/sim` imports inside `@arcward/ui` Layer 6).
- `@arcward/ui` (`Panel`, `PanelInstance`, `h`, `setAttr`, `setText`).
- `@arcward/perfkit` (`measureBudget` in Chromium tests).

## Produces

- `packages/ui/src/panels/transit-ride/types.ts`: closed labels, event constants (`TRANSIT_RIDE_EVENT`, `TRANSIT_RIDE_READY_EVENT`, `TRANSIT_RIDE_ACTION_EVENT`), WCAG `< 3 Hz` flicker clamping (`WCAG_MAX_SHADOW_FLICKER_HZ = 2.5`), formatting helpers, and defensive `normalizeTransitRideDetail`.
- `packages/ui/src/panels/transit-ride/svg.ts`: zero-`innerHTML` SVG route schematic builder encoding segment health without colour alone (`solid`, `dashed`, `gapped`) + direction arrow.
- `packages/ui/src/panels/transit-ride/panel.ts`: dormant panel (`id: 'transit-ride'`, `area: 'bottom-left'`, `order: 72`) with station selector `<dialog>`, compressed-ride gauge, and action dispatch (`board-route`, `select-station`, `repair-segment`, `abort-ride`).
- Additive alphabetical exports in `packages/ui/src/index.ts` right after `./panels/thermals/types.ts`.

## Definition of done

- `pnpm --filter @arcward/ui lint`, `typecheck`, Node + Chromium tests (`script-decoder` non-conflicting), `node tools/check/src/cli.ts`, and `pnpm --filter @arcward/web build` pass.
- `measureBudget` dormant `< 0.01 ms` and active `< 0.15 ms`; `mount.browser.test.ts` & `layout-overlap.browser.test.ts` pass untouched.
