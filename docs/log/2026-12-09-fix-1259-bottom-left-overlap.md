# 2026-12-09 — Fix #1259: Prevent bottom-left M2 action panels from overlapping controls-hint at 1280×720

- **Agent:** `antigravity gemini-4-neon` (`testkit-fix`)
- **Issue:** `#1259`
- **Branch:** `antigravity/fix-1259-bottom-left-overlap`

## Problem

When all M2 bottom-left flags are active simultaneously (`time`, `mode`, `thermals`, `signal-cairns`, `physical-artifacts`, `echo-stones`, `world-markings`) on a `1280×720` viewport, `.aw-bottom-left` had no height cap and climbed 5+ px into `.aw-top-left`'s `controls-hint` panel.

## Fix

- `packages/ui/src/style.ts`:
  - Added left-column height budget custom properties (`--aw-lh-ring`, `--aw-lh-tour`, `--aw-lh-orrery`, `--aw-lh-controls`, `--aw-lh-presence`) driven by `:has()` rules on visible `.aw-top-left` panels (mirroring the existing `--aw-rh-*` pattern for `.aw-p-perf-hud` on the right column).
  - Bounded `.aw-ui .aw-bottom-left` on desktop viewports (`@media (min-width: 641px)`) with `max-height: max(140px, calc(100dvh - 36px - var(--aw-lh-ring) - var(--aw-lh-tour) - var(--aw-lh-orrery) - var(--aw-lh-controls) - var(--aw-lh-presence)))`, `overflow-y: auto`, `overscroll-behavior: contain`, `scrollbar-width: thin`, and `flex: 0 0 auto` on child panels so stacked M2 panels scroll cleanly without clipping or overlapping `.aw-top-left`, while leaving normal bare `/` and `1440×900` views scrollbar-free and mobile (`<= 640px` / `.aw-phone`) untouched.
- `packages/ui/src/layout-overlap.browser.test.ts`:
  - Added Chromium `1280×720` regression test activating all 7 in-flow bottom-left M2 panels alongside expanded `ring-picker` + `controls-hint` and asserting `tlRect.bottom <= blRect.top`, `hintRect.bottom <= blRect.top`, and `overflowY === 'auto'`.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions`)
- `pnpm --filter @arcward/ui typecheck` & `lint` (`118` files, `0` issues): PASS
- `pnpm --filter @arcward/ui exec vitest run --project node src/style.test.ts`: **2/2 PASS**
- `pnpm --filter @arcward/ui exec vitest run --project chromium-isolated src/layout-overlap.browser.test.ts src/panels/craft/panel.browser.test.ts src/mobile-layout.browser.test.ts src/a11y.browser.test.ts`: PASS
