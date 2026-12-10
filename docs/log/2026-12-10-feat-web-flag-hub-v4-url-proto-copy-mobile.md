# Session Log: Web Flag Hub v4 — URL/Pathname/Hash Bounds, Prototype-Safe View/Apply/Catalog, Isolated Copy/Search & Mobile Overflow Wrapping

- **Date:** 2026-12-10
- **Author:** `[antigravity gemini-4-neon]` (`markings-ui`)
- **Branch:** `antigravity/feat-web-flag-hub-v4-url-proto-copy-mobile`
- **Scope:** `apps/web/src/flag-hub/{url.ts,search.ts,boot.ts,url.test.ts,boot.test.ts,flag-hub-v2.browser.test.ts}`

## Summary of Changes

1. **Bounded Flag/Token/Hash Sanitization, Protocol-Relative Pathname Guard & Prototype-Safe View Extraction (`apps/web/src/flag-hub/url.ts`):**
   - Exported `MAX_FLAG_HUB_FLAGS = 128`, `MAX_FLAG_HUB_TOKEN_CHARS = 64`, and `MAX_FLAG_HUB_HASH_CHARS = 256`.
   - Bounded `sanitizeFlagList` scan count, token length, and distinct flag count.
   - Added `sanitizePathname` stripping C0/C1/DEL control characters and rejecting non-`/` or protocol-relative `//` pathnames (`-> '/'`).
   - Hardened `normalizeHash` to strip C0/C1/DEL control characters and cap hash length at `MAX_FLAG_HUB_HASH_CHARS`.
   - Added `extractFiniteView` enforcing `!Array.isArray` + `Object.hasOwn` on `view`, `view.pos.{ts0,s,u,h}`, `view.look`, and `view.timeS`, and verifying finite numeric coordinates before calling `addressFromView`.

2. **Isolated Clipboard/Search Callbacks, Query Bounds & Mobile Overflow Wrapping (`apps/web/src/flag-hub/search.ts`):**
   - Exported `MAX_FLAG_HUB_QUERY_CHARS = 128`.
   - Hardened `filterFlagHubEntries` against non-array `entries`, null/array elements, and non-string `rawQuery`, capping query length and stripping control characters.
   - Isolated `getEntries()`, `getActiveCount()`, `getShareUrl()`, and both synchronously throwing and asynchronously rejecting `opts.copyText()` inside `try/catch` so `copyFlagsUrl()` never produces unhandled Promise rejections and always updates the status live region.
   - Added `min-width: 0` + `overflow-wrap: anywhere` to `.aw-flaghub-copy-status` and `.aw-flaghub-search-empty` (and its inner `<span>`), and added `max-height: max(220px, calc(100dvh - 32px))`, `overscroll-behavior: contain`, and `overflow-wrap: anywhere` to `@media (max-width: 600px) dialog.aw-flaghub-dialog` before the `:where(body:has(...))` caption/toast yields.

3. **Prototype-Safe Apply/Catalog, Isolated `composedPath()` & `.aw-clean` Parity (`apps/web/src/flag-hub/boot.ts`):**
   - Exported `MAX_FLAG_HUB_CATALOG_ENTRIES = 256`.
   - Hardened `sanitizeCatalog` with `!Array.isArray` + `Object.hasOwn` on `name`/`task`/`turnsOn`, entry count capping, and C0/C1/DEL control-character stripping.
   - Hardened `onApply` to enforce `!Array.isArray` + `Object.hasOwn` on `CustomEvent.detail.{flags,keepHub}`.
   - Wrapped `ev.composedPath()` in `isEditableTargetIsolated` with `try/catch` + `Array.isArray` guard, added `.aw-clean` parity in `isFlagHubCleanViewActive`, rejected protocol-relative `//` paths in `buildShareableFlagsUrl`, and isolated `addEventListener` & `app.onRingChange` in `try/catch`.

4. **Regression Tests (`apps/web/src/flag-hub/{url.test.ts,boot.test.ts,flag-hub-v2.browser.test.ts}`):**
   - Added unit tests for flag/token/hash caps, protocol-relative/javascript pathname rejection, non-finite & prototype-inherited views, prototype-inherited `APPLY`/`catalog` filtering, throwing `composedPath()`/`copyText()` isolation, and real Chromium `390×844` long-query wrapping (`0 px` horizontal overflow).

## Verification

- `./node_modules/.bin/biome check apps/web/src/flag-hub`: **9 files, 0 issues**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/web` Node Vitest (`src/flag-hub/ src/skeleton/bundle-diet.test.ts`): **4/4 files, 24/24 PASS (`881 ms`; `buildFlagHubUrl = 0.0090 ms/call` vs `0.05 ms` budget)**
- `@arcward/web` real Chromium (`src/flag-hub/flag-hub-v2.browser.test.ts`): **1/1 file, 1/1 PASS (`109 ms`)**
- `./node_modules/.bin/vite build apps/web`: **PASS (`2,179` modules, `1.12 s`)**
