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

- Sequential repro (`pnpm --filter @arcward/web exec vitest run --project chromium-isolated --no-file-parallelism src/skeleton/walk-mechanics.browser.test.ts src/expedition-journal/expedition-journal.browser.test.ts` on `20ef0623d`): `2/2` files / `2/2` tests PASS in `7.08 s` (`0` `expedition-journal.milestone` events emitted by `walk-mechanics.browser.test.ts`).
- Full uncached `[chromium-slot]` `@arcward/web:test:browser` on `20ef0623d`: `chromium-isolated` **`97/97` files / `258/258` tests PASS** in `25.68 s`; `vitest.copy.config.ts` **`22 passed | 1 skipped (23)` files / `72 passed | 2 skipped (74)` tests PASS** in `13.99 s` (`41.7 s` total).
- Full `pnpm check` on `20ef0623d`: **`pnpm check passed on 20ef0623d in 10 s`** (`19/19` repo checks PASS; `@arcward/web` `lint` `1,009` files / `typecheck` / `build` `2,393` modules / `test:node` **`279/279` files / `1,574/1,574` tests** + `test:browser` PASS).

