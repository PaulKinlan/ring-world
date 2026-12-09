# Session Log — Fix `#3055` (`.aw-trials-root` Overlap Beneath `.aw-oneill-pill` / `.aw-first-light`)

- **Date:** 2026-12-09
- **Agent:** `[antigravity gemini-4-neon]` (`testkit-fix`)
- **Issue:** `#3055`
- **Branch:** `antigravity/fix-3055-flight-trials-overlap`

## Root Cause

`apps/web/src/flight-trials/ui.ts` positioned `.aw-trials-root` at `left: 50%; top: 60px; transform: translateX(-50%); z-index: 12;`, which placed it directly behind `.aw-oneill-pill` and `.aw-first-light` (`top: 64px..102px; z-index: 23..24`), leaving the `Trials (Alt+Shift+T)` chip completely buried and unclickable when combined with `?flags=oneill-cylinder` or `?flags=first-light`.

## Fix

1. **`apps/web/src/flight-trials/ui.ts`:**
   - Added `#5106`-clean `:has()` top-center yield rules matching `#2898`/`#2938`/`#2997`/`#3035`:
     `body:has(.aw-oneill-pill:not([hidden])) .aw-trials-root, body:has(.aw-first-light:not([hidden])) .aw-trials-root { top: 108px; }`
   - Raised `.aw-trials-root` `z-index` to `22` (below `.aw-oneill-pill` `24` and modals `>= 30`), added `max-width: calc(100vw - 24px)`, and added a `@media (max-width: 640px)` flex-wrap rule for `.aw-trials-chip` so narrow viewports never clip.
   - Exported `FLIGHT_TRIALS_CSS` for direct test coverage.
2. **Tests (`flight-trials.test.ts`, `flight-trials.browser.test.ts`):**
   - Pinned standalone `top: 60px`, `:has(.aw-oneill-pill:not([hidden]))` / `:has(.aw-first-light:not([hidden]))` `top: 108px`, and `#5106` compliance in Node unit tests.
   - Added real Chromium bounding-box regression test (`flight-trials.browser.test.ts`) proving `0 px` overlap (`yieldedRect.top >= pillRect.bottom`) when `.aw-oneill-pill` or `.aw-first-light` is visible, clean restoration to `60px` when hidden/removed, Clean View hiding, and full `dispose()` cleanup.

## Verification

- `node tools/check/src/cli.ts`
- `pnpm exec biome check apps/web/src/flight-trials/`
- `pnpm --filter @arcward/web typecheck`
- `pnpm --filter @arcward/web exec vitest run --project node src/flight-trials/flight-trials.test.ts src/skeleton/flags.test.ts src/skeleton/bundle-diet.test.ts`
- `pnpm --filter @arcward/web build`
- Independent Chromium browser test & review via `@verifier-3`.
