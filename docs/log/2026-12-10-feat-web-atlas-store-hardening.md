# 2026-12-10 — Atlas Store Hardening (`apps/web/src/atlas-store/**`)

**Tool / Model:** `[antigravity gemini-4-neon]` (swarm worker `contracts`)
**Branch:** `antigravity/feat-web-atlas-store-hardening`

## What I did

Hardened browser-local IndexedDB atlas validation, persistence, and channel binding in `apps/web/src/atlas-store/**`:

1. **Own-property validation & bounded record caps (`apps/web/src/atlas-store/validate.ts`)**
   - Enforced `Object.hasOwn` across every record and nested object read in `isValidFeatureRef`, `isValidRingPos`, `isValidEntry`, `isValidWaypoint`, `validateAtlasRecord`, and `readRingSummary` so prototype-inherited fields are rejected cleanly.
   - Exported explicit structural safety caps (`MAX_ATLAS_ENTRIES = 100_000`, `MAX_ATLAS_WAYPOINTS = 10_000`, `MAX_ATLAS_VISITED_SECTORS = 100_000`, `MAX_ATLAS_WAYPOINT_LABEL_LEN = 1_024`) enforced in both `validateAtlasRecord` and `readRingSummary`, plus C0/DEL control-character rejection on waypoint labels.
2. **IndexedDB store resilience & bounded pending buffer (`apps/web/src/atlas-store/store.ts`)**
   - Exported `MAX_PENDING_RINGS = 128` and bounded the `pending` write map (evicting the oldest ring key when full) so blocked or slow IndexedDB handles cannot grow memory unboundedly.
   - Guarded empty/whitespace `dbName` to fall back to `ATLAS_DB_NAME`.
   - Wrapped `eventTarget?.addEventListener('pagehide', onPageHide)` and `req.onsuccess` `req.result` access in `try/catch`.
   - Hardened `save()` to reject arrays and prototype-inherited `ringKey`.
3. **Channel & lifecycle isolation (`apps/web/src/atlas-store/boot.ts`)**
   - Hardened `bindAtlasChannel` (`opts.initialSnapshot` and `onAtlas` callbacks) with `!Array.isArray` and `Object.hasOwn(..., 'ringKey')`.
   - Isolated throwing `app.onRingChange` registration in `attachAtlasStore` so initial ring persistence still runs, and wrapped teardown `flush()`/`dispose()` to prevent unhandled rejections.
4. **Regression tests (`apps/web/src/atlas-store/store.test.ts`)**
   - Added Node regression coverage for prototype-inherited fields, control-char/oversized waypoint labels, `MAX_ATLAS_ENTRIES` fail-fast rejection, `MAX_PENDING_RINGS` eviction, empty `dbName`, throwing `addEventListener`, and throwing `onRingChange`.

## Verification

- `pnpm exec biome check apps/web/src/atlas-store/`: **0 issues**
- `pnpm exec tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `pnpm --filter @arcward/web exec vitest run --project node src/atlas-store/store.test.ts src/skeleton/bundle-diet.test.ts`: **2/2 files, 8/8 PASS (`895 ms`)**
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/atlas-store/store.browser.test.ts`: **1/1 file, 10/10 PASS (`142 ms`, 10,000-entry load `7.15 ms` vs `50 ms` real budget)**
- `pnpm --filter @arcward/web build`: **PASS**
