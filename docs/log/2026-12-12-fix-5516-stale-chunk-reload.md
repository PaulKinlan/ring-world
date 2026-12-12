# 2026-12-12 — `fix-5516`: Guarded `vite:preloadError` & Lazy-Flag Stale Chunk Reload Recovery (`Closes #5516`)

- **Tool / Model:** `[antigravity hydrogen-l-tf-high]` (`worldgen-terrain`)
- **Branch:** `antigravity/fix-5516-stale-chunk-reload` (off `origin/main` `ac5830ba7`)
- **Issue:** Closes `#5516` (`found,bug,size-S`)

## Root Cause Analysis

Live telemetry on production build `8178907` showed 8 unhandled/error-logged `TypeError: Failed to fetch dynamically imported module` failures across `/assets/boot-*.js` (6x), `/assets/offer-*.js` (`lighter-graphics-offer`, 1x), and `/assets/stings-*.js` (`audio-stings`, 1x) when open tabs crossed an atomic Workers Static Assets deploy:

1. `installStaleChunkRecovery()` (`apps/web/src/skeleton/stale-chunk.ts`) only mounted a passive reload banner after `startSkeleton()` (`wire.ts`) — it was not wired into `main.ts` early startup and never auto-reloaded once per deploy.
2. Over 30 lazy flags (including `lighter-graphics-offer` `offer.ts` and `audio-stings` `stings-boot.ts` / other `*/boot.ts` modules) load via `mountLazyFlag()` (`apps/web/src/skeleton/frame-yield.ts`), whose `.catch(...)` called each flag's `onError` (`obs.error`) directly without routing through `reportIfStaleChunk()`, suppressing `unhandledrejection` and emitting `obs.error`.
3. Verified `apps/web/src/sw.ts` (`handleNavigation`, `#5388`) already executes `await fetchFn(request)` strictly network-first and only serves cached `/` shell HTML inside `catch` when offline.

## Changes (`6` files strictly inside `apps/web/src/`)

1. **`apps/web/src/skeleton/chunk-reload.ts` (`109` LOC `<= 140`):**
   - Implements `tryGuardedStaleChunkReload()` using `sessionStorage` sentinel `arcward:chunk-reload-ts` and `CHUNK_RELOAD_COOLDOWN_MS = 60_000`: emits `obs.event('app.stale_chunk_reload', ...)` and triggers `location.reload()` at most once per 60 s when online, returns `'offline'` immediately when `navigator.onLine === false`, and fails closed (`'cooldown'`) if `sessionStorage` is unavailable or throws.
   - Exports `installBootChunkReloadHandler()` to install early `vite:preloadError` + `unhandledrejection` recovery from `main.ts`.
2. **`apps/web/src/skeleton/stale-chunk.ts`:**
   - Adds `autoReload`, `isBootFallback`, `reloadStorage`, and `now` options, cleanly handing off between `main.ts` boot fallback and `wire.ts` session recovery (no double listeners; restores boot fallback on `wire` teardown) and falling back to `.aw-stale-chunk-notice` + deduplicated `web.stale-chunk` during cooldown.
3. **`apps/web/src/skeleton/frame-yield.ts` (`+2` LOC):**
   - Routes `mountLazyFlag()` import failures through `reportIfStaleChunk(err, 'lazy-flag')` before invoking `opts.onError`, eliminating `obs.error` noise on `boot-*.js`, `offer-*.js`, `stings-*.js`, and all lazy flags.
4. **`apps/web/src/main.ts` (`+2` LOC):**
   - Calls `installBootChunkReloadHandler()` immediately at page entry.
5. **Tests (`apps/web/src/skeleton/chunk-reload.test.ts` & `stale-chunk.test.ts`):**
   - Covers online first stale chunk -> reload once + `app.stale_chunk_reload`, repeated stale chunk within 60 s -> `'cooldown'` + calm notice + zero loop, >= 60 s expiry -> reload allowed, offline -> `'offline'` + zero reload/storage write, throwing `sessionStorage` -> fail-closed `'cooldown'`, `mountLazyFlag` `offer-*.js`/`stings-*.js` suppression vs genuine bug forwarding, and boot/session handoff.

## Verification

- Targeted Vitest Node tests (`chunk-reload.test.ts`, `stale-chunk.test.ts`, `sw.test.ts`) + `biome check` + `tsc`.
- Off-GPU `TURBO_FORCE=true pnpm check --strict --browser=none` and full `[chromium-slot]` `TURBO_FORCE=true pnpm check --strict` recorded on the PR.
