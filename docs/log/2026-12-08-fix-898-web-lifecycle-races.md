# Fix `apps/web` lifecycle, ring-swap async races, lazy-import cache, and cookie guards (#898)

- **Tool / Model:** Antigravity (`gemini-4-neon`, worker `testkit-fix`)
- **Date:** 2026-12-08
- **Issue:** #898
- **Branch:** `antigravity/fix-898-web-lifecycle-races`

## What was found & fixed

Audited `apps/web/src/{app.ts,atlas-store,skeleton,flags,instant-class-switch,workers,mobile}` for storage/cookie errors, teardown leaks, and async races across `dispose()` / `updateRing()` (staying 100% disjoint from `craft/**`, `bench/**`, and open PRs):

1. **`apps/web/src/app.ts`**
   - Added `ringGen` + `abortStartView` tracking so calling `app.updateRing()` cancels any in-flight bare-ring `findStartPlace()` search and prevents stale pre-swap spawn/look results from clobbering the swapped ring on `sim` or `lastView`.
   - Guarded `readCookie()` with `try/catch` so restricted `document.cookie` access (e.g. sandboxed iframe `SecurityError`) never aborts boot.
   - Isolated each cleanup callback in `app.stop()` (`try/catch`, reporting via `obs.error`) and guarded `w.terminate()` so a failing teardown hook never skips remaining callbacks or leaks Web Workers.
2. **`apps/web/src/atlas-store/boot.ts`**
   - Subscribed `attachAtlasStore()` to `app.onRingChange` so live ring hot-swaps stop the previous `AtlasBinding`, flush pending writes, reset the rejection latch, and rebind `bindAtlasChannel` for the new `ringKey` (loading its stored atlas and saving its updates).
3. **`apps/web/src/flags/instant-class-switch.ts` & `apps/web/src/instant-class-switch/swap.ts`**
   - Cleared `controllerPromise` and `worldgenModulePromise` on rejection so transient dynamic-import failures never permanently poison future ring swaps, and logged swap/import failures via `obs.error` instead of triggering unhandled rejections.
4. **`apps/web/src/flags/ui-onboarding-and-privacy.ts`**
   - Read `curSpec()` after `await import('@arcward/ui')` so `mountUi` initializes with the live spec if `updateRing()` ran during the lazy chunk import.
   - Guarded `document.cookie` access inside `setTelemetryConsent` with `try/catch`.
   - Tracked DOM/UI/sink/listener cleanups incrementally so a mid-mount throw tears down partial resources cleanly without leaking `#arcward-ui`.
5. **`apps/web/src/flags/worldgen-notable-features.ts`**
   - Subscribed to `app.onRingChange` to rebuild `worldCtx = wg.ringContext(next.spec)` and invalidate `lastQueryPos` / `cachedFeatures`, and read `app.spec ?? activeSpec` in `draw()`.
6. **`apps/web/src/skeleton/wire.ts`**
   - Isolated each flag stop callback in `skeleton.stop()` with `try/catch` (`obs.error`) so `app.stop()` always runs and terminates workers even if one flag's teardown throws.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `@arcward/web` `typecheck` & `lint`: PASS (`162` files, `0` issues)
- `@arcward/web` Node (`app.test.ts`, `flags/app-atlas-store.test.ts`, `instant-class-switch/swap.test.ts`, `flags/worldgen-notable-features.test.ts`, `flags/crash-replay.test.ts`, `flags/audio-ambience.test.ts`): **6/6** files, **28/28** tests PASS (`1.08 s`)
- `@arcward/web` Chromium (`app.browser.test.ts`, `atlas-store/store.browser.test.ts`, `flags/instant-class-switch.browser.test.ts`, `flags/ui-onboarding-and-privacy.browser.test.ts`, `flags/worldgen-notable-features.browser.test.ts`, `skeleton/skeleton.browser.test.ts`): **6/6** files, **42/42** tests PASS (`20.72 s`)
