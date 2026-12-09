---
id: ui-fauna-guide
title: "Dormant Creature Field Guide / Bestiary HUD (?flags=fauna, Wave M3-B)"
milestone: M3
wave: 24
package: packages/ui
issue: 1624
owns:
  - docs/tasks/ui-fauna-guide.md
  - docs/log/2026-12-09-ui-fauna-guide.md
  - packages/ui/src/panels/fauna-guide/**
  - packages/ui/src/index.ts
depends_on:
  - ui-overlay
  - worldgen-fauna
  - sim-fauna
critical_path: false
size: M
design:
  - 08-performance-and-observability.md
  - 12-fauna.md
  - 30-accessibility.md
needs_gpu: no
---

## Goal

Provide an opt-in, strictly dormant Creature Field Guide / Bestiary HUD (`?flags=fauna`, Wave M3-B) displaying discovered ring-seeded creature lineages, ecological diet, circadian activity patterns (`diurnal`, `crepuscular`, `nocturnal`, `continuous`), active local herd states (`graze`, `roam`, `flee`, `curious`, `roost`, `swim`, `glide`, `burrow`, `patrol`), and live scatter alerts.

## Design Requirements

1. **Strict dormancy (`0` idle cost):**
   - Mounts with `el.hidden = true`, `0` DOM nodes inside the panel host, `0` `<style>` injection, and `0` per-frame work until activated via `FAUNA_GUIDE_EVENT` (`arcward:fauna-guide`, `active: true`).
2. **Ecological & herd telemetry fidelity (`packages/worldgen/src/fauna`, `packages/sim/src/fauna`):**
   - Renders compact trigger pill (`Fauna <discovered>/<total>` + optional scatter alert indicator) and modal bestiary dialog (`dialog.aw-fguide-dialog`) without text `<input>`/`<select>` traps.
   - Displays summary vitals (Lineages Discovered, Active Herds & Individuals, Sun/Circadian Phase, Scatter Alerts), species cards (lineage clade, body plan, diet, circadian pattern, herd state badge, scattered warning), and selected-species dossier with **Track Nearest Herd** (`track-herd`) and **Quiet Observe** (`quiet-observe`) action events (`FAUNA_GUIDE_ACTION_EVENT`).
3. **Accessibility & isolation (`docs/design/30-accessibility.md`):**
   - Solid WCAG 2.2 AA colors (`>= 4.5:1` contrast) across pill, cards, warning scatter badges, and `.aw-ui button.aw-fguide-*` selectors.
   - Supports `0.75–2.0x` `--aw-scale` viewport containment, `@media (forced-colors: active)`, zero `innerHTML`, zero edits to `packages/core`, `pnpm-lock.yaml`, `packages/ui/src/style.ts`, or `packages/ui/src/mount.ts`.

## Definition of done

- `biome check`, `@arcward/ui typecheck`, Node unit tests, Chromium (`fauna-guide`, `a11y`, `layout-overlap`, `mount`) tests, `node tools/check/src/cli.ts`, and `@arcward/web build` pass.
- Dormant update cost `<= 0.02 ms` (`<= 0.20 ms` Rule-9 CI ceiling); active update cost `<= 0.20 ms` (`<= 2.0 ms` Rule-9 CI ceiling).
- Logged in `docs/log/2026-12-09-ui-fauna-guide.md`.
