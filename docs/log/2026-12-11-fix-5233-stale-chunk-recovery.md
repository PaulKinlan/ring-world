# 2026-12-11 — Graceful Stale Hashed-Chunk Deploy Recovery (#5233)

**Agent:** `[antigravity gemini-4-neon-high]` (`render-terrain`)  
**Issue:** `#5233` (`found`, `bug`, `size-S`)  
**Branch:** `antigravity/fix-5233-stale-chunk-recovery`

## What changed

- **`apps/web/src/skeleton/stale-chunk.ts`:**
  - Added `isStaleChunkError(err, opts)` and `extractChunkName(err)` recognizing Chrome (`Failed to fetch dynamically imported module`), Firefox (`error loading dynamically imported module`), Safari (`Importing a module script failed`), and Vite CSS/JS preload (`Unable to preload CSS for` / `vite:preloadError`) failures when `navigator.onLine !== false`.
  - Added `installStaleChunkRecovery()` + `reportIfStaleChunk(err, source)`:
    - Listens to `vite:preloadError` and `unhandledrejection` on `window` (`preventDefault()` when matched) and intercepts caught lazy-import errors routed via `reportIfStaleChunk`.
    - Deduplicates telemetry to **one** structured `obs.event('web.stale-chunk', { source, chunk })` per session instead of spamming `obs.error` across repeated tool clicks.
    - Surfaces a single non-blocking, accessible (`role="status"`, `aria-live="polite"`, `z-index: var(--aw-z-hud-popover, 50)`, zero `innerHTML`, zero `!important`, `forced-colors` supported) notice: *"A newer version of Arcward is live — reload to load this tool."* with `Reload` and `Dismiss` actions.
    - Cleans up listeners, notice element, and ref-counted stylesheet on `stop()`.
- **`apps/web/src/skeleton/wire.ts` & `apps/web/src/skeleton/bare-launchers.ts`:**
  - Installed `installStaleChunkRecovery()` in `startSkeleton` (disposed on `skeleton.stop()`) and routed lazy `import(...)` catches (`storage-persistence.load`, `bindings-editor.load`, `bare-launcher.tool-dock`, `craft.models.load`, `flag.apply`, and `safeObsError` in `bare-launchers.ts`) through it while preserving normal `obs.error` reporting for genuine bugs.
- **`apps/web/src/skeleton/stale-chunk.test.ts`:** Added unit tests covering all browser error formats, offline bypass, 15× failure deduplication into 1 `web.stale-chunk` event and 0 `obs.error`, non-chunk passthrough, Reload/Dismiss/re-show UI lifecycle, and clean `stop()` teardown.

## Verification

- Targeted Node tests (`src/skeleton/stale-chunk.test.ts`, `src/skeleton/wire.test.ts`, `src/skeleton/bundle-diet.test.ts`): `3/3` files, `24/24` tests PASS.
- Off-GPU `pnpm check --strict --browser=none`: `19/19` repo checks (incl. `ui-hygiene`, `hud-z-ladder`, `no-innerhtml`), `@arcward/web` lint (`1,307` files), `typecheck`, `vite build`, and `348/348` files / `2,079/2,079` Node tests PASS.
- Full uncached `TURBO_FORCE=true pnpm check --strict` on `0e79cccc9` (merged `origin/main` `a7207c9ba`, `0` cached): `pnpm check passed on 0e79cccc9 in 72 s` (`19/19` repo checks in `2.3 s`; `@arcward/web` lint `1,318` files, typecheck, `vite build`, `351/351` files / `2,131/2,131` Node tests, `121/121` files / `412/412` `chromium-isolated` browser tests, `22 passed | 1 skipped (23)` files / `72 passed | 2 skipped (74)` `vitest.copy` browser tests in `55.48 s`).
