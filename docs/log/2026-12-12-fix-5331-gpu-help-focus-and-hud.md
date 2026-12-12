# Log: #5331 — Focus `#aw-gpu-help` alertdialog on open and yield game HUD chrome

- **Issue:** `#5331` (`web/gpu-help: no-WebGPU alertdialog never takes focus and the game HUD stays up behind it`)
- **Branch:** `antigravity/fix-5331-gpu-help-focus-and-hud` (from `origin/main` `94ee790d5`)
- **Date:** 2026-12-12

## Problem

When `showGpuHelpPanel` opens `#aw-gpu-help` (`role="alertdialog"`, `tabIndex = -1`, `popover="manual"`):

1. `root.focus()` was never called after `showPopover()`, leaving focus on `document.body` (or behind the dialog) rather than moving screen-reader/keyboard focus to the fatal alertdialog.
2. Competing game chrome (`#arcward-ui` / `.aw-ui` RING / hints / Walk-Fly / Share-Photo-Live / privacy `telemetry-notice`, `#aw-hud-dock`, `.aw-first-light`, `.aw-ring-time`, `#skeleton-status`, `#boot-message`'s delayed no-frame fallback, and other top-level `.aw-*` pills) stayed visible and interactive behind (or ghosted over) `#aw-gpu-help`.
3. `Tab` / `Shift+Tab` could leave the panel and no `inert` state protected background controls or `document.body` siblings added asynchronously by staggered flag boot.

## Changes

- **`apps/web/src/gpu-help/panel.ts`:**
  - Set `aria-modal="true"` on `#aw-gpu-help`, added `:focus-visible` rule on `#${GPU_HELP_ID}`, and added `body:has(#${GPU_HELP_ID})` rules in `GPU_HELP_CSS` (zero `!important`, zero `.aw-ui[hidden]`, zero `z-index`, keeping `@media (forced-colors: active)` last) to hide game HUD chrome (`#arcward-ui`, `.aw-ui`, `#aw-hud-dock`, `#skeleton-status`, `#boot-message`, `.aw-first-light`, `.aw-ring-time`, `.aw-oneill-pill`, `.aw-mobile-hint`, `.aw-mobile-full`, `.aw-p-telemetry-notice`, `#aw-graphics-note`, `#aw-pressure-note`, and direct `body > [class*="aw-"]` HUD siblings while preserving `#aw-gpu-help`, `#aw-stale-chunk-notice`, and `#quality-unsupported`).
  - Called `root.focus({ preventScroll: true })` (with plain `.focus()` fallback) after `showPopover()`.
  - Marked non-system `document.body` siblings as `.inert = true` (plus a `MutationObserver` on `document.body` `{ childList: true }` for late-mounted staggered flags, cleaned up on disconnect/remove) and restored `.inert` + previous focus cleanly on `panel.remove()` or replacement via `activeCleanupByDoc`.
  - Added `Tab` / `Shift+Tab` focus containment inside `#aw-gpu-help` without swallowing `Escape` or interfering with `[data-action="retry"]`.
- **`apps/web/src/gpu-help/panel.test.ts` & `apps/web/src/gpu-help/panel.browser.test.ts`:**
  - Added Node unit tests (`panel.test.ts`) and Chromium browser assertions (`panel.browser.test.ts`) covering `GPU_HELP_CSS`, `focus()` on open, `Tab` / `Shift+Tab` containment, `Escape` non-blocking, `retry`, background `.inert` + `display: none` (including late-arriving chrome and preserved `#aw-stale-chunk-notice`), and full restoration on `remove()`.

## Verification

- **Off-GPU Check (`6c10b3b55`):** `TURBO_FORCE=true pnpm check --strict --browser=none` -> `pnpm check passed on 6c10b3b55 in 94 s` (`0` cached: `19/19` repo checks `37.9 s`, `@arcward/web` lint `1378` files, `tsc`, `vite build` `2836` modules, Node `364/364` `2219/2219` in `32.87 s`).
- **Full Chromium Check (`panel.browser.test.ts` + full `pnpm check --strict`):** Targeted `src/gpu-help/panel.browser.test.ts` (`5/5` in `47 ms`); re-running full uncached `TURBO_FORCE=true pnpm check --strict` on the updated test + log commit.
