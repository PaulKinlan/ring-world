# 2026-12-13 — Fix `#5828`: stale-deploy worker/module `ErrorEvent` recovery and SW stale HTML eviction

## Summary

Fixed the live production deploy-rollover failure (`Uncaught TypeError: Failed to fetch dynamically imported module: https://arcward.app/assets/render-boot-BEjsw7QK.js` on a SW-cached HTML navigation) across client boot chunk recovery and the Service Worker.

## Changes

- **`apps/web/src/skeleton/stale-chunk.ts` & `apps/web/src/skeleton/chunk-reload.ts`**:
  - Attached a `'error'` (`ErrorEvent`) listener on `window` inside `installStaleChunkRecovery()` (cleanly detached on `stop()`) and exported `reportWorkerError()` for worker error hooks.
  - Added `unwrapErrorInput()` so `ErrorEvent`s (`{ error, message, filename }`) unwrap cleanly, fall back to `filename` for `extractChunkName()` when Safari omits the URL in `message`, and strictly preserve `#5621` (anchored `(?:Uncaught\s+)?` runtime-crash checks and `isJsRuntimeErrorClass` ensure `TypeError`/`ReferenceError`/`SyntaxError` runtime crashes never trigger reloads).
- **`apps/web/src/sw.ts`**:
  - Added `isStaleHashedJsAssetResponse()` and `evictStaleNavigationShells()` in `createSwFetchHandler()`: when any Tier-1 hashed `/assets/*-<hash>.{js,mjs}` request receives a `404`/`410` or `text/html` SPA fallback, deletes any stale entry for that asset and evicts cached `arcward-build-*` offline HTML shells before returning the response so the subsequent guarded reload hits fresh `index.html`, while preserving valid `arcward-immutable-v1` GLB/texture/WASM assets and `arcward-manifests-v1`.
- **`apps/web/src/skeleton/stale-chunk.test.ts` & `apps/web/src/sw.test.ts`**:
  - Added unit tests for `window` `'error'` `ErrorEvent` recovery (`TypeError: Failed to fetch dynamically imported module`, Safari `error: null` + `filename`, `reportWorkerError`), `#5621` runtime crash non-misclassification on `ErrorEvent`, listener removal on `stop()`, and SW navigation-shell eviction on `404` / `text/html` chunk responses.

## Verification

- `pnpm --filter @arcward/web run lint`, `pnpm --filter @arcward/web run typecheck`, `pnpm --filter @arcward/web exec vitest run --project node src/skeleton/stale-chunk.test.ts src/skeleton/chunk-reload.test.ts src/sw.test.ts`, and `env -u CI TURBO_FORCE=true pnpm check --strict --browser=none` run against committed branch; full strict check receipt recorded on PR.
