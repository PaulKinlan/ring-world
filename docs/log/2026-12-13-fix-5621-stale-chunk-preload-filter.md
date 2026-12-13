# 2026-12-13 — `fix-5621`: Filter Runtime JS Evaluation Crashes Out of `vite:preloadError` Stale-Chunk Recovery (`Closes #5621`)

- **Tool / Model:** `[antigravity gemini-3.1-pro]`
- **Branch:** `antigravity/fix-5621-stale-chunk-preload-filter` (off `origin/main` `126db4ca0`)
- **Issue:** Closes `#5621` (`found,bug,size-S`)

## Root Cause Analysis

On live production (`https://arcward.app/`, build `126db4ca0386`), `#5587` threw `TypeError: Cannot read properties of undefined (reading 'producer')` inside a freshly fetched chunk (`assets/grid-*.js`).

Vite 8.3.8's `__vitePreload` helper (`node_modules/vite/dist/node/chunks/node.js`) wraps `baseModule()` (`import(...)`) with `.catch(handlePreloadError)` and dispatches `vite:preloadError` with `e.payload = err` for **any** rejection — not only CSS `<link>` preloads (`new Error('Unable to preload CSS for ...')`) or module fetch failures, but also JS evaluation/runtime crashes thrown while executing a freshly fetched chunk.

Because `isStaleChunkError(err, opts)` in `apps/web/src/skeleton/stale-chunk.ts` returned `true` unconditionally whenever `opts.fromPreloadEvent` was `true`:
1. `handleError()` treated `#5587`'s `TypeError` as a stale deploy chunk and recorded it in `seenPreloadErrors`.
2. Downstream `unhandledrejection` called `ev.preventDefault()`, and `reportLazyImportError` / `mountLazyFlag` suppressed `obs.error`, making `/admin/api` report a false `0` errors while production was crashing on every page load.
3. `tryGuardedStaleChunkReload()` triggered an automatic reload, hit the same runtime crash inside the 60 s cooldown, emitted `web.stale-chunk { source: 'vite-preload' }` with no `chunk`, and permanently pinned `"A newer version of Arcward is live — reload to load this tool. [Reload] [Dismiss]"` on every reload.
4. Additionally, `onPreloadError` used `ev.payload ?? ev.detail ?? ev`, which fell back to the `vite:preloadError` `Event` itself if a chunk threw `undefined` or `null`.

## Changes

- **`apps/web/src/skeleton/stale-chunk.ts`:**
  - Removed the unconditional `if (opts.fromPreloadEvent) return true;` shortcut in `isStaleChunkError(err, opts)`.
  - Always returns `false` for JS runtime/evaluation error classes (`ReferenceError`, `SyntaxError`, `RangeError`, `EvalError`, `URIError` via both `instanceof` and `.name`) and runtime evaluation `TypeError` messages (`Cannot read properties of undefined/null`, `Cannot set properties of undefined/null`, `Cannot destructure property`, `Cannot access ... before initialization`, `undefined/null is not an object`, `can't access property`, `is not a function/constructor/iterable`, `is undefined/null`, `Assignment to constant variable`).
  - When `opts.fromPreloadEvent` is `true`, returns `true` only for genuine module/CSS preload/fetch failures: `DYNAMIC_IMPORT_PATTERNS` (including Chrome `Failed to load module script`), explicit `PRELOAD_EVENT_PATTERNS` (`Unable to preload`, preload error/reset/timeout, `Failed to fetch`, `NetworkError`, `Load failed`, `error loading`, `Loading [CSS] chunk`, `Cannot load script`, invalid JS MIME type, HTTP `404` without matching `-404.` chunk hashes), `NetworkError` `DOMException`, or a raw `<link>` `Event` (`type === 'error'` with no JS error `message`/`name`/`error`).
  - Non-`fromPreloadEvent` calls retain the stricter `DYNAMIC_IMPORT_PATTERNS` matching so unrelated app `fetch()` errors are never misclassified as stale chunks.
  - Updated `onPreloadError` to read `'payload' in ev` / `'detail' in ev` without falling back to `ev` itself.
- **`apps/web/src/skeleton/stale-chunk.test.ts`:**
  - Expanded `isStaleChunkError` unit coverage for preload-specific fetch/network/404/`<link>` errors vs non-preload isolation.
  - Added end-to-end `#5621` regression test verifying that `vite:preloadError` carrying `#5587`'s `TypeError: Cannot read properties of undefined (reading 'producer')`, `ReferenceError` TDZ, `SyntaxError`, `RangeError`, `EvalError`, `URIError`, property-404 `TypeError`, `-404.` chunk hash errors, and empty/`undefined` payloads return `false`, do not call `preventDefault()`, do not trigger `onReload` or touch `sessionStorage`, do not mount the reload notice, do not emit `web.stale-chunk` or `app.stale_chunk_reload`, and let real crashes reach `obs.error`, while real stale JS and CSS chunks via `vite:preloadError` still recover cleanly.

## Verification

- Targeted Node unit tests (`stale-chunk.test.ts`, `chunk-reload.test.ts`, `wire.test.ts`): `3/3` files, `28/28` tests PASS.
- Off-GPU uncached strict check (`TURBO_FORCE=true pnpm check --strict --browser=none`) on `ba814214a` (merged `origin/main` `05526d6e8`): `pnpm check passed on ba814214a in 28 s` (`0` cached, `4/4` tasks, `21/21` repo checks in `2.9 s`, `@arcward/web` lint `1,506` files, `typecheck`, `vite build` `2,983` modules, `bundle-budget` ratchet PASS, `403/403` Node test files / `2,346/2,346` tests PASS in `19.87 s`).
- Full browser/WebGPU uncached strict check (`ARCWARD_BROWSER_WORKERS=2 TURBO_FORCE=true pnpm check --strict`): run on the final merged head commit (`origin/main` `49f0dff4a`) and exact receipt posted on PR `#5625`.
