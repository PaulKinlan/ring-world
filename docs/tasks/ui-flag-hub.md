---
id: ui-flag-hub
title: "Dormant feature & milestone flag explorer (?flags=flag-hub)"
milestone: M6
wave: 22
package: packages/ui
issue: 1414
owns:
  - docs/tasks/ui-flag-hub.md
  - docs/log/2026-12-09-ui-flag-hub.md
  - packages/ui/src/panels/flag-hub/**
  - packages/ui/src/index.ts
depends_on:
  - ui-overlay
critical_path: false
size: M
design:
  - 07-links-and-naming.md
  - 08-performance-and-observability.md
  - 30-accessibility.md
needs_gpu: no
---

## Goal

Provide a calm, opt-in Feature & Milestone Flag Explorer panel (`?flags=flag-hub`) so contributors and reviewers can browse feature flags grouped by milestone, apply curated milestone showcase bundles in one click, or toggle individual flags and emit the updated flag list via `FLAG_HUB_APPLY_EVENT` for `@arcward/web` navigation.

## Design Requirements

1. **Strict dormancy (`0` idle cost):**
   - Starts with `el.hidden = true`, `0` DOM nodes inside the panel root, `0` `<style>` injection, and `0` per-frame work until activated via `FLAG_HUB_EVENT` (`arcward:flag-hub`, `active: true` or `visible: true`).
2. **Milestone grouping & curated preset bundles:**
   - Groups catalog flags under all five milestone headings: `M2 Craft & Audio`, `M3 Living Ring`, `M4 Transit / Lore / Building`, `M5 Survival & Inventory`, and `M6 Beyond the Ring` (plus `Other Registered Flags` for any runtime-discovered flags passed via `availableFlags`).
   - Includes quick-apply preset bundles (`Living Ring`, `Chord Flight`, `Survival + Building`, `System Space`).
   - Preserves active unknown/custom URL flags and keeps `flag-hub` included unless turned off.
   - Emits `FLAG_HUB_APPLY_EVENT` (`arcward:flag-hub-apply`) on `document` with normalized `{ flags, keepHub, presetId, source, urlQuery }` whenever a preset, flag toggle, or reset action is clicked.
3. **Accessibility & isolation (`docs/design/30-accessibility.md`):**
   - Contrast `>= 4.5:1` across pill trigger, dialog modal, milestone group cards, preset chips, and active/inactive toggle pills (`#0e1420` / `#f4f7fc` solid colors).
   - Every button rule carries `.aw-ui button.aw-flaghub-*` selector specificity to override `.aw-ui button`.
   - Supports `0.75–2.0x` `--aw-scale` scaling and `@media (forced-colors: active)`.
   - Zero `innerHTML`, zero free-text URL inputs, zero edits to `packages/core`, `pnpm-lock.yaml`, `packages/ui/src/style.ts`, `packages/ui/src/mount.ts`, or `packages/ui/src/mount.browser.test.ts`.

## Definition of done

- `node tools/check/src/cli.ts`, `biome check`, `@arcward/ui` `typecheck`, Node `31/31`, and Chromium tests (`flag-hub`, `a11y`, `layout-overlap`) pass.
- Dormant update cost `<= 0.02 ms` (`<= 0.20 ms` Rule-9 CI ceiling); active update cost `<= 0.20 ms` (`<= 2.0 ms` Rule-9 CI ceiling).
- Logged in `docs/log/2026-12-09-ui-flag-hub.md`.
