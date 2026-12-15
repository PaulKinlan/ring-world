# 2026-12-15 — Early overview dispatch in `worldgen-link.ts` on `setRing` (`#6358`)

- **Role:** `[antigravity m4-mcp-key]`
- **Issue:** `#6358`
- **Branch:** `antigravity/perf-6358-early-overview-worldgen-link`
- **Base:** `origin/main@84916c09b`

## Problem (`#5374` Cold-Boot Critical Path Audit)

On live bare `/` cold boots, `app.ts` sends `setRing` to the render worker immediately after `init` (`~853 ms`), while `Renderer.#runSetup()` awaits GPU device + pass shader compilation (`~830 ms` until `first-frame: 1683 ms`). Because `apps/web/src/integration/worldgen-link.ts` skipped `requestOverview()` whenever `overviewTakers.length === 0` (prior to `onPasses`), all `gen0..3` worldgen workers sat idle for `~830 ms` and then ran `genOverview` (`OVERVIEW_PRIORITY = -1e9`) after first frame ahead of L12 spawn terrain tiles.

## Changes

- **`apps/web/src/integration/worldgen-link.ts`:**
  - Added `EARLY_OVERVIEW_FLAGS` (`atmo-hifi`, `render-sky`, `render-hifi`, `overview-skirt`), `wantsOverviewEarly`, and `passesObserved` tracking.
  - On `onInit(init)`, records `wantsOverviewEarly` from `init.flags` and resets `passesObserved = false`.
  - In `setRing(s)`, calls `requestOverview(s, key)` immediately when `overviewTakers.length > 0 || (!passesObserved && wantsOverviewEarly)` instead of waiting for `onPasses`.
  - In `onPasses(passes)`, sets `passesObserved = true`:
    - When `overviewTakers.length > 0`, uploads all already-arrived `bands` on Frame 1 (`for (const b of bands) uploadOverviewBand(b)`) and relies on `requested === key` guard in `requestOverview` so zero duplicate `genOverview` jobs are submitted.
    - When `overviewTakers.length === 0`, cancels any early overview/inland-water work via `stopOverview()`.
- **`apps/web/src/integration/worldgen-link.test.ts`:**
  - Added 4 focused unit tests covering immediate `genOverview` dispatch on `setRing` + synchronous Frame-1 upload with zero duplicate jobs, `onRing`-before-`onInit` ordering, rapid ring-switch cancellation prior to `onPasses`, and suppression/cleanup when sky flags or overview takers are absent (`37/37` tests pass).

## Verification Log

- Stage 1 (`0` Chromium): pending below.
