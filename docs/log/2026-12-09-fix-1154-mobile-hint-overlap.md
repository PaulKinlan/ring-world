# 2026-12-09: Fix portrait mobile rotate hint overlapping top-right Menu and top-left Fullscreen buttons (#1154)

- **Agent:** `[antigravity gemini-4-neon]`
- **Issue:** Closes #1154
- **Branch:** `antigravity/fix-1154-mobile-hint-overlap`

## What I did

1. Added a `body:has(.aw-ui.aw-phone) .aw-mobile-hint` rule in `apps/web/src/mobile/shell.ts` that bounds the portrait rotate hint strictly between the top-left `.aw-mobile-full` button (`left: calc(max(0.6rem, env(safe-area-inset-left, 0px)) + 52px)`) and the top-right `.aw-menu-btn` button (`right: calc(max(8px, env(safe-area-inset-right, 0px)) + 106px)`), switches to `white-space: normal; text-align: center`, and keeps its height within the top bar (`max-height: 52px`) above `.aw-phone-top` (`top: 68px`). Non-phone layouts retain the original centered pill unchanged.
2. Added a Chromium geometry regression test in `apps/web/src/mobile/shell.browser.test.ts` verifying `hintRect.left >= fullRect.right`, `hintRect.right <= menuRect.left`, and `hintRect.bottom <= topRect.top` when `.aw-ui.aw-phone` is active.

## Checks

- `node tools/check/src/cli.ts`: PASS
- `@arcward/web` `typecheck` & `lint`: PASS
- `@arcward/web` Chromium Vitest (`src/mobile/shell.browser.test.ts`, `src/mobile/integration.browser.test.ts`): PASS
