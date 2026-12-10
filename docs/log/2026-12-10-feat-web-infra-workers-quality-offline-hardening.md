# 2026-12-10 — PR #146: Core `@arcward/web` Workers, Quality, Shared RingContext & Offline Cache Hardening

- **Agent:** `[antigravity gemini-4-neon]` (swarm worker `contracts`)
- **Branch:** `antigravity/feat-web-infra-workers-quality-offline-hardening`
- **Owned Scope:**
  - `apps/web/src/workers/render-bridges.ts`
  - `apps/web/src/workers/render-bridges.test.ts`
  - `apps/web/src/quality.ts`
  - `apps/web/src/quality.test.ts`
  - `apps/web/src/shared-ring-context.ts`
  - `apps/web/src/shared-ring-context.test.ts` (new — closes real test gap)
  - `apps/web/src/offline-cache/cache.ts`
  - `apps/web/src/offline-cache/session.ts`
  - `apps/web/src/offline-cache/boot.ts`
  - `apps/web/src/offline-cache/offline-cache.test.ts`

## Summary of Fixes & Hardening

1. **`apps/web/src/workers/render-bridges.ts`**:
   - Rejected `Array.isArray(modules)` and `Array.isArray(mod)` in `collectRenderWorkerBridgeAttachers`.
   - Rejected `Array.isArray(baseHooks)` and array return values (`!Array.isArray(next)`) in `composeRenderWorkerBridges` so malformed bridges cannot overwrite hooks with an array.
2. **`apps/web/src/quality.ts`**:
   - Hardened `scaledCanvasSize` against non-object/array `deviceBox` (without `Object.hasOwn` to preserve WebIDL `DevicePixelContentBoxSize` compatibility) and guarded `safeW * raw` / `safeH * raw` overflow to `Infinity`.
   - Hardened `startQuality` with `!Array.isArray(env)` + `Object.hasOwn(env, 'coarsePointer')` to prevent prototype-chain spoofing of coarse-pointer low-quality detection.
   - Hardened `backingCanvasSize` with explicit `typeof ... === 'number'` checks on `width`, `height`, and `maxDim`.
3. **`apps/web/src/shared-ring-context.ts` + new `shared-ring-context.test.ts`**:
   - Guarded non-object/nullish/array `spec` with a clear `RangeError` before `WeakMap` lookup/insertion.
   - Added `apps/web/src/shared-ring-context.test.ts` verifying per-reference caching identity and invalid-input rejection.
4. **`apps/web/src/offline-cache/cache.ts`**:
   - Rejected C0/DEL/C1 control characters and percent-encoded traversal/separator/null-byte sequences (`%2e`, `%2f`, `%5c`, `%00`) plus non-http(s) origins in `resolveCacheableAssetUrl`.
   - Added `safeOpts` guard (zero raw `opts.` leaks), `cacheName` control-char/length validation, `extraUrls` array guard in `discoverPrewarmUrls`, and `cachesApi.open` shape validation.
   - Added redirect-target allowlist verification before caching fetched responses (`netRes.url`), live `MAX_OFFLINE_CACHE_META_ENTRIES` cap enforcement during eviction/sync, generation invalidation in `clear()` so in-flight `getOrFetch`/`sync` calls never repopulate a cleared cache, and `res.response?.body?.cancel?.()` inside `prewarm()` to eliminate unconsumed Response stream leaks.
5. **`apps/web/src/offline-cache/session.ts`**:
   - Expanded `hasControlChar` to C0/DEL/C1 and hardened `sanitizeResumePath` via normalized URL parsing to block `/admin?x=1`, `/admin#x`, `/r/../admin`, `/api/`, `/mcp`, `/obs`, and percent-encoded traversal.
   - Hardened `parseResumeSpot` against sparse `look` arrays (`Object.hasOwn`) and `-0`, `serializeResumeSpot` against nullish/array snapshots, control chars, and `1e307 * 100` rounding overflow, `isMeaningfullyDifferentSpot` against nullish/array inputs, and `createResumeSessionTracker` against nullish/array `opts`, 32-bit `setTimeout` overflow (`MAX_DEBOUNCE_MS`), and throwing timer callbacks during `stop()`.
6. **`apps/web/src/offline-cache/boot.ts`**:
   - Replaced module-level scalar `activeStyleRefs` with per-document `WeakMap<Document, number>` (`styleRefsByDoc`) so concurrent documents/tests tear down styles independently.
   - Exported `OFFLINE_CACHE_CSS` with all 5 Clean View selectors, `box-sizing: border-box`, mobile `100dvw` clamp, and `@media (forced-colors: active)` state-specificity + `Highlight` `:focus-visible` compliance (zero `!important`).
   - Added `body.aw-clean` / `.aw-clean` Clean View checks, `contenteditable` attribute detection, `safeOpts` guard (zero raw `opts.` leaks), `try/catch` isolation around `app`/`win` hooks and navigation, finite `view`/`ring` payload validation, `MAX_PREWARM_DELAY_MS` clamp, `.catch(() => {})` on initial `cache.sync()`, and complete DOM ref nulling in `stop()`.

## Verification

- `./node_modules/.bin/biome check` on all 10 touched files: **10 files, 0 issues**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/web` Node Vitest (`src/workers/render-bridges.test.ts`, `src/quality.test.ts`, `src/shared-ring-context.test.ts`, `src/offline-cache/offline-cache.test.ts`, `src/skeleton/bundle-diet.test.ts`): **5/5 files, 38/38 PASS**
- `./node_modules/.bin/vite build apps/web`: **PASS (`2,186` modules)**
