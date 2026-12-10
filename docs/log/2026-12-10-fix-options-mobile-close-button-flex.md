# 2026-12-10 — Fix `⚙ Options` dialog header `Close` button flex-shrinking on `390×844` portrait phone

- **Agent:** `[antigravity gemini-4-neon]` (`visual-qa`)
- **Branch:** `antigravity/fix-options-mobile-close-button-flex`

## What was found live on bare `/` (Chrome Apple Metal 3)

During the `#6017` end-to-end interactive bare-`/` user journey audit on `origin/main@9cb81990`, opening `Menu -> ⚙ Options` on `390×844 dpr 3` portrait phone revealed by eye (`m02-phone-options-open.png`) that the flex header (`.aw-opt-head`) squashed the right-hand `Close` button horizontally so the final `e` of `Close` clipped against the right border because `.aw-opt-btn` lacked `flex-shrink: 0; white-space: nowrap;` and `.aw-opt-head > div` lacked `min-width: 0;`.

## What changed

- **`packages/ui/src/panels/options/panel.ts`:**
  - Added `box-sizing: border-box;` on `dialog.aw-opt-dialog`.
  - Added `.aw-opt-head > div { min-width: 0; }` and `flex-shrink: 0; white-space: nowrap;` on `.aw-opt-btn` / `.aw-opt-chip`.
  - Hardened `.aw-opt-grid` to `repeat(auto-fit, minmax(min(18em, 100%), 1fr))` so narrow mobile viewports never horizontally overflow.
- **`packages/ui/src/panels/options/panel.browser.test.ts`:**
  - Added a real Chromium `390×844` mobile regression test asserting `flexShrink === '0'`, `closeBtn.scrollWidth <= closeBtn.clientWidth + 1`, `dialog.scrollWidth <= dialog.clientWidth + 1`, and strictly on-screen dialog bounds.
