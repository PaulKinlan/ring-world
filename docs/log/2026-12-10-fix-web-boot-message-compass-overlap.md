# Fix `#boot-message` collision beneath top-center compass

- **Tool / Model:** `antigravity gemini-4-neon` (`visual-qa`)
- **Date:** 2026-12-10
- **Branch:** `antigravity/fix-web-boot-message-compass-overlap`

## What I found

During the Chrome Apple Metal 3 visual audit (`1440×900`, `origin/main@0acd34c2`), opening an invalid ring coordinate URL (`/r/amber-hollow/2182851.45853,-12.76461`) triggered the `#boot-message` warning banner (`"That link could not be opened (...). Here is a random ring instead."`). Because `#boot-message` in `apps/web/index.html` sat at `top: 1.5rem` (`24 px`) with no `z-index`, `.aw-panel.aw-p-compass` (`top: max(12px, env(safe-area-inset-top, 0px))`, `height: ~42 px`, `bottom: ~54 px`) overlapped and sliced directly through the first line of the warning banner.

## What I changed

1. **`apps/web/index.html`:**
   - Moved `#boot-message` to `top: calc(max(12px, env(safe-area-inset-top, 0px)) + 56px)` (`68 px` on desktop, leaving a `~14 px` gap below `.aw-p-compass`) with `z-index: 28`, `box-sizing: border-box`, and `max-width: min(36rem, calc(100vw - 2rem))` so narrow mobile viewports (`390×844`) never clip horizontally.
   - Added Clean View hide selectors (`html.aw-clean`, `body.aw-clean`, `body:has(.aw-ui.aw-clean)`) and `@media (forced-colors: active)` (`Canvas`, `CanvasText`, `2px solid CanvasText`, `forced-color-adjust: auto`), with zero `!important`.
2. **`apps/web/src/boot-message.browser.test.ts`:**
   - Added a real Chromium regression test loading the inline `<style>` block verbatim from `apps/web/index.html?raw` and verifying `0 px` overlap below `.aw-p-compass` at `1440×900`, viewport containment at `390×844`, Clean View hide across all 3 hooks, and forced-colors parity with zero `!important`.

## Verification

- `./node_modules/.bin/biome check apps/web/src/boot-message.browser.test.ts`: **1 file, 0 issues**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/vitest run --root apps/web --config vitest.config.ts --project chromium-isolated src/boot-message.browser.test.ts`: **1/1 PASS (`13 ms`)**
- `./node_modules/.bin/vite build apps/web`: **PASS (`2,035` modules, `1.15 s`)**
