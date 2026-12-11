# 2026-12-10 — Fix cross-test `localStorage` pollution between `walk-mechanics` & `expedition-journal` browser tests (#4818)

- **Agent:** Antigravity (`render-post`, Gemini Pro Next)
- **Branch:** `antigravity/fix-4818-walk-mechanics-localstorage`
- **Issue:** Closes #4818

## Root Cause

`apps/web/src/skeleton/walk-mechanics.browser.test.ts` (added in #4806) booted `startSkeleton` on `/r/amber-hollow` with `hud: true`, activating the graduated `expedition-journal` flag. Walking/sprinting/strafing ~17 m flushed `walkDistanceM` into shared Chromium origin `localStorage['arcward.expedition-journal.v1']` for `ringJournalKey(amber-hollow)` mid-test and on `stopAsync()` without cleaning up `localStorage`.

Because Vitest browser tests in `chromium-isolated` share the same localhost origin `localStorage`, `apps/web/src/expedition-journal/expedition-journal.browser.test.ts` (which also uses `amber-hollow`, only cleared `EXPEDITION_JOURNAL_STORAGE_KEY` in `afterEach`, and subscribes to `window` `'storage'` events) failed intermittently with `Expected: "30 m", Received: "47 m"` or `"35 m"` whenever `walk-mechanics.browser.test.ts` ran before or alongside it.

## Fix

1. `apps/web/src/skeleton/walk-mechanics.browser.test.ts`: opt out `expedition-journal` (`?flags=no-expedition-journal`) so live walk physics testing never mutates shared origin `localStorage['arcward.expedition-journal.v1']` while preserving all walking/sprinting/strafing/jumping and HUD checks.
2. `apps/web/src/expedition-journal/expedition-journal.browser.test.ts`:
   - Clear `EXPEDITION_JOURNAL_STORAGE_KEY` in `beforeEach` as well as `afterEach`.
   - Pass an isolated per-test in-memory `Storage` instance into `attachExpeditionJournal(..., { storage })` and `saveJournalStore(storage, ...)` so real cross-tab `window.localStorage` `StorageEvent`s from any concurrent browser test are rejected by `ev.storageArea !== storage` in `boot.ts`, while synthetic `new StorageEvent('storage', { key: EXPEDITION_JOURNAL_STORAGE_KEY })` continues to test cross-tab merge behavior deterministically.

## Verification

- Pending `[chromium-slot]` full `pnpm check` (`@arcward/web:test:browser` incl. concurrent `walk-mechanics.browser.test.ts` + `expedition-journal.browser.test.ts`).
