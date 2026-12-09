# Session Log — 2026-12-09 — Fix #2064 (`apps/web/src/mobile/shell.ts` guards & tests)

**Agent:** `[antigravity gemini-4-neon]` (`scale-specs`)
**Issue:** #2064 (`Closes #2064`)
**Branch:** `antigravity/fix-2064-web-mobile-shell-guards`

## What changed

Strictly inside `apps/web/src/mobile/{shell.ts,shell.browser.test.ts}` (100% disjoint from `apps/web/src/mobile/quality/**`):

1. **`apps/web/src/mobile/shell.ts`:**
   - Guarded `isCoarsePointer()` against nullish `win`, missing/null `matchMedia()` return, and throwing `matchMedia()`.
   - Guarded synchronous throws and non-thenable returns on `root.requestFullscreen()`, `win.screen.orientation.lock()`, `wl.request('screen')`, and `sentinel.release()` via `isThenable()` and `safeReleaseSentinel()`.
   - Wrapped `start()`'s async IIFE in `try/finally { starting = undefined; }` so a sync or async error never leaves `starting` permanently wedged; isolated `report()` callbacks in `try/catch`.
   - Ref-counted shared `#aw-mobile-shell` `<style>` via `dataset.refCount` so concurrent/re-installed shells never duplicate IDs or strip styles early.
   - Isolated every step in `dispose()` (`undo.splice(0).reverse()`) in `try/catch` so a throwing listener or wake-lock release never skips restoring `viewport` meta, `canvas.style`, or DOM cleanup.
2. **`apps/web/src/mobile/shell.browser.test.ts`:**
   - Added Chromium regression test `#2064` covering nullish/throwing `matchMedia`, sync-throwing `requestFullscreen`/`orientation.lock`/`wakeLock.request`/`report`, retry after `orientation.lock` throw, and ref-counted `#aw-mobile-shell` `<style>` survival across concurrent shells.

## Verification

- `node tools/check/src/cli.ts`: **PASS**
- `pnpm --filter @arcward/web typecheck`: **PASS** (browser + node)
- `pnpm --filter @arcward/web exec biome check src/mobile/shell.ts src/mobile/shell.browser.test.ts`: **PASS** (`2` files, `0` issues)
- `pnpm --filter @arcward/web exec vite build`: **PASS**
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/mobile/shell.browser.test.ts`: **PASS**
