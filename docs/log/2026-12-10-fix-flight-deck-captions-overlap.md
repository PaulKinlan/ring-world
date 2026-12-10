# 2026-12-10 — Fix `?flags=flight-deck` burying bare-`/` `audio-captions` (`Sound: On / Captions: On`)

- **Agent:** `[antigravity gemini-4-neon]` (`visual-qa`)
- **Branch:** `antigravity/fix-flight-deck-captions-overlap`

## What was found live on bare `/` (Chrome Apple Metal 3)

During the `#5875` 22-flag real Chrome Apple Metal 3 sweep on `origin/main@13864a0c`, `/?flags=flight-deck` rendered `.aw-flight-deck` at `bottom: 12px` (`y=450..888`), completely burying bare-`/` `[data-panel="audio-captions"]` (`Sound: On / Captions: On`, `y=853..882`) by `364 × 29 px`.

## What changed

- **`apps/web/src/flight-deck/ui.ts`:**
  - Exported `FLIGHT_DECK_CSS` and added equal-specificity `:where(body:has(...))` bottom-banner yield tiers (`64px` -> `116px` -> `152px` -> `188px`, with matching `max-height` reductions) above `.aw-p-audio-captions:not([hidden]):not(:empty)`, 1–2 `.aw-cap-pill:not([hidden])`, and `.aw-toast.aw-show` (zero `!important`).
  - Added `@media (min-width: 720px) and (max-width: 1120px)` bottom-center corridor width (`min(368px, max(240px, calc(100vw - 676px)))`) so the deck stays clear of `mode` and `PRIVACY` on split-screen desktops (`960×768`).
  - Completed 4-selector Clean View parity (`html.aw-clean`, `body.aw-clean`, `.aw-ui.aw-clean`, `body:has(.aw-ui.aw-clean)`).
- **`apps/web/src/flight-deck/flight-deck.test.ts` & `apps/web/src/flight-deck/flight-deck.browser.test.ts`:**
  - Added unit CSS guards and real Chromium layout regression test verifying `12px -> 64px -> 116px` lifting with `0 px` overlap at `1440×900`, corridor clearance at `960×768`, on-screen bounds at `390×844`, and `body.aw-clean` hiding.
