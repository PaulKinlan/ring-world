# 2026-12-10 — Offline Cache & Session Resume Hardening (`apps/web/src/offline-cache/**`)

**Tool / Model:** `[antigravity gemini-4-neon]` (swarm worker `contracts`)
**Branch:** `antigravity/feat-web-offline-cache-hardening`

## What I did

Hardened the PWA bounded asset cache manager and tab-discard/crash session resume store in `apps/web/src/offline-cache/**`:

1. **Bounded Cache Storage manager (`apps/web/src/offline-cache/cache.ts`)**
   - Exported `MAX_OFFLINE_CACHE_META_BYTES = 131_072`, `MAX_OFFLINE_CACHE_META_ENTRIES = 512`, and `MAX_PREWARM_BATCH = 64`.
   - Enforced `http:`/`https:` origin validation in `normalizeOrigin` (falling back safely to `location.origin` or `https://arcward.app` on non-http(s) or malformed origins).
   - Fixed `discoverPrewarmUrls` so `NaN`/non-finite `limit` falls back to `OFFLINE_CACHE_MAX_PREWARM` instead of allowing unbounded URL collection.
   - Enforced pre-`JSON.parse` size cap (`MAX_OFFLINE_CACHE_META_BYTES`), entry count cap (`MAX_OFFLINE_CACHE_META_ENTRIES`), `!Array.isArray`, and `Object.hasOwn` lookups in `readStoredMeta`.
   - Hardened `measureResponseBytes` to accept only strict non-negative integer `Content-Length` headers (`/^\d+$/` + `Number.isSafeInteger`), and bypassed Cache Storage for responses carrying `Cache-Control: no-store`.
   - Guarded `nowMs()` against throwing or non-finite returns, trimmed `cacheName`, and guarded/capped `prewarm(urls)` against non-array inputs and batches `> MAX_PREWARM_BATCH`.
2. **Session resume store & tracker (`apps/web/src/offline-cache/session.ts`)**
   - Enforced `Object.hasOwn` across every top-level and `pos` field in `parseResumeSpot`, rejected array `pos` values, and rejected C0/DEL control characters in `ringName` and `ringClass`.
   - Guarded `serializeResumeSpot` against non-finite `savedAtMs`, `pos`, and `look` values so `NaN`/`Infinity` never serialize as `null` JSON.
   - Guarded `formatResumeAge` against non-finite timestamps (returning `'just now'` instead of `'NaNd ago'`) and `isMeaningfullyDifferentSpot` against non-finite/negative `minDisplacementM`.
   - Wrapped `opts.readSnapshot()`, `opts.onSaved()`, and `doc`/`win` `addEventListener`/`removeEventListener` in `try/catch` inside `createResumeSessionTracker`.
3. **Regression tests (`apps/web/src/offline-cache/offline-cache.test.ts`)**
   - Added Node regression coverage for every hardened cache and session resume path.

## Verification

- `pnpm exec biome check apps/web/src/offline-cache/`: **5 files, 0 issues**
- `pnpm exec tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `pnpm --filter @arcward/web exec vitest run --project node src/offline-cache/offline-cache.test.ts src/skeleton/bundle-diet.test.ts`: **2/2 files, 14/14 PASS (`967 ms`)**
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/offline-cache/offline-cache.browser.test.ts`: **1/1 file, 1/1 PASS (`9 ms`)**
- `pnpm --filter @arcward/web build`: **PASS (`2,169` modules)**
