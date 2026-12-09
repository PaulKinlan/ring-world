# 2026-12-09 — fix(ui/artifacts,cairns,field-journal,world-markings): WCAG prefers-reduced-motion, forced-colors, and composer button CSS specificity (`#1407`)

- **Tool / model:** `antigravity gemini-4-neon`
- **Issue:** `#1407`
- **Branch:** `antigravity/fix-1407-ui-a11y-specificity`

## Problem

A full WCAG 2.2 AA CSS specificity audit across all 28 `packages/ui/src/panels/**` panels found four remaining specificity mismatches after earlier `.aw-ui button.<class>` (`(0,2,1)` / `(0,3,1)`) upgrades:

1. **`packages/ui/src/panels/artifacts/panel.ts`**:
   - `@media (prefers-reduced-motion: reduce)` only targeted `.aw-artifact-marker[data-audible="true"]` (`(0,2,0)`), which lost to `.aw-ui button.aw-artifact-marker[data-audible="true"]` (`(0,3,1)`), leaving audible chime markers animating (`aw-chime-pulse 1.8s infinite`) even when reduced motion is enabled.
   - `@media (forced-colors: active)` targeted `.aw-artifact-marker` (`(0,1,0)`), losing to `.aw-ui button.aw-artifact-marker` (`(0,2,1)`), and omitted `.aw-ui button.aw-artifact-{kind-btn,submit,cancel}`.
   - `.aw-artifact-kind-btn` (`min-height: 44px`), `.aw-artifact-kind-btn[aria-pressed="true"]`, and `.aw-artifact-cancel` (`min-height: 36px`) still lost to base `.aw-ui button` (`(0,1,1)`).
2. **`packages/ui/src/panels/cairns/panel.ts`**:
   - `@media (forced-colors: active)` and `@media (prefers-reduced-motion: reduce)` targeted `.aw-cairn-marker` (`(0,1,0)`), losing to `.aw-ui button.aw-cairn-marker` (`(0,2,1)`), and forced-colors omitted `.aw-ui button.aw-cairn-{kind-btn,submit,cancel}`.
   - `.aw-cairn-kind-btn` (`min-height: 44px`) and `.aw-cairn-cancel` (`min-height: 36px`) still lost to base `.aw-ui button` (`(0,1,1)`).
3. **`packages/ui/src/panels/field-journal/panel.ts`**:
   - `@media (forced-colors: active)` omitted `.aw-ui button.aw-journal-{btn,chip,primary}` (`(0,2,1)`) and `.aw-ui button.aw-journal-chip[aria-pressed="true"]` (`(0,3,1)`).
4. **`packages/ui/src/panels/world-markings/panel.ts`**:
   - `@media (prefers-reduced-motion: reduce)` targeted `.aw-markings-{stamp,pigment,roll}-btn` (`(0,1,0)`) instead of `.aw-ui button.aw-markings-*-btn` (`(0,2,1)`).

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions`)
- `@arcward/ui` `tsc --noEmit`: PASS
- `@arcward/ui` `biome check packages/ui`: PASS (`140` files, `0` issues)
- `@arcward/ui` Chromium browser tests:
  - `artifacts`, `cairns`, `field-journal`: **3/3 files, 16/16 tests PASS** (`1.71 s`)
  - `world-markings`, `a11y`: **2/2 files, 9/9 tests PASS** (`4.02 s`)
