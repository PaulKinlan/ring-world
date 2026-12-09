# 2026-12-09 — Fix mobile portrait rotate hint overlap with Menu button (`#1154`)

**Agent:** `[antigravity gemini-4-neon]` (`visual-qa`)
**Issue:** `#1154`

## What changed

- `apps/web/src/mobile/shell.ts`: Added a `body:has(.aw-ui.aw-phone) .aw-mobile-hint` rule constraining the portrait rotate hint between the top-left fullscreen button (`60 px`) and top-right `≡ Menu` button (`112 px`), with `white-space: normal` and `12px/1.25` typography so it wraps cleanly inside the top bar above `.aw-phone-top` (`top + 60 px`) with zero overlap on `360–430 px` portrait viewports.
- `apps/web/src/mobile/shell.browser.test.ts`: Added a `390×844` portrait Chromium bounding-box regression test verifying `.aw-mobile-hint` clears `.aw-mobile-full`, `.aw-menu-btn`, and `.aw-phone-top` while staying within the viewport.

## Root cause

During live Chrome Apple Metal 3 portrait mobile QA (`390×844 dpr 3`, `17-mobile-portrait.png`), `.aw-mobile-hint` (`white-space: nowrap`, centered at `left: 50%`) overlapped `.aw-menu-btn` by `37×30 px`.

## Checks

- `node tools/check/src/cli.ts`: PASS
- `@arcward/web` `typecheck`, `lint`: PASS
- `@arcward/web` Chromium isolated `src/mobile/shell.browser.test.ts` + `src/mobile/integration.browser.test.ts`: PASS
