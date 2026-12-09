# 2026-12-09 — fix(ui/atlas,echo-stones,presence): button CSS specificity overrides (`#1294`)

- **Tool / model:** `antigravity gemini-4-neon`
- **Issue:** `#1294`
- **Branch:** `antigravity/fix-1294-ui-button-specificity`

## Problem

Base stylesheet `packages/ui/src/style.ts` defines `.aw-ui button` (specificity `(0,1,1)`), `.aw-ui button:hover:not(:disabled)` (`(0,3,1)`), and `.aw-ui button[aria-pressed="true"]` (`(0,2,1)`). A full audit of `packages/ui/src/panels/**` found three remaining panels defining single-class `(0,1,0)` / `(0,2,0)` `<button>` rules that were silently overridden:

1. **`packages/ui/src/panels/atlas/panel.ts`**: `.aw-atlas-row` (`background: rgb(255 255 255 / 0.04)`, `border: 1px solid transparent`, `padding`, `min-height`), `.aw-atlas-row:hover`, `.aw-atlas-filter`, and `.aw-atlas-wp-rm`.
2. **`packages/ui/src/panels/echo-stones/panel.ts`**: `.aw-echo-play-btn` and `.aw-echo-submit` primary accent CTAs (`background: var(--aw-accent-bg)`, `border-color: var(--aw-accent)`), plus `.aw-echo-secondary`, `.aw-echo-policy-btn`, and `.aw-echo-chip`.
3. **`packages/ui/src/panels/presence/panel.ts`**: `.aw-presence-jump` primary Explore-mode Jump CTA (`background: var(--aw-accent-bg)`, `border-color: var(--aw-accent)`), and `.aw-presence-chip`.

## Changes

- Scoped the affected `<button>` selectors in `packages/ui/src/panels/{atlas,echo-stones,presence}/panel.ts` to `.aw-ui button.<class>` (and `.aw-ui button.aw-atlas-row:hover:not(:disabled)`), preserved `.aw-ui button.aw-presence-jump[hidden] { display: none; }` specificity, and added matching `@media (forced-colors: active)` button rules so Windows High Contrast / forced-colors mode stays compliant.
- Added Chromium computed-style regression assertions to:
  - `packages/ui/src/panels/atlas/panel.browser.test.ts`
  - `packages/ui/src/panels/echo-stones/echo-stones.browser.test.ts`
  - `packages/ui/src/panels/presence/presence.browser.test.ts`

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions`)
- `@arcward/ui` `tsc --noEmit`: PASS
- `@arcward/ui` `biome check packages/ui`: PASS (`118` files, `0` issues)
- `@arcward/ui` Chromium browser tests (`atlas/panel.browser.test.ts`, `echo-stones/echo-stones.browser.test.ts`, `presence/presence.browser.test.ts`): **3/3 files, 15/15 tests PASS** (`1.33 s`)
- `@arcward/ui` Node unit tests (`atlas/virtual.test.ts`, `echo-stones/echo-stones.test.ts`, `presence/presence.test.ts`): PASS
