# Log — Web Integration APIs & Search Defensive Hardening (`explore-api`, `mobile-layout-api`, `quality-api`, `touch-api`, `shader-debug-overlay`, `start-view-search`)

**Tool / model:** `[antigravity gemini-flash-next]`  
**Date:** 2026-12-09  
**Branch:** `antigravity/fix-web-integration-apis-guards` (from `origin/main@de923327`)

## Findings & Fixes

1. **`apps/web/src/integration/explore-api.ts` & `explore-api.test.ts`:**
   - Guarded `totalRingSectors` and `createExploreBinding().ring` against non-finite or non-positive `RingSpec` dimensions (`0` fallback).
   - Validated finite `RingPos`, `tick`, and `look` in `writePose` (`readViewSnapshot`), `sim.on('view')` fallback caching, `setWaypoint`, and `clearWaypoint` so poisoned `NaN`/`Infinity` poses never enter shared `ViewState` or outbound sim commands.
   - Wrapped `offAtlas`, `offDiscovery`, and `offView` in `try/catch` inside `dispose()` so one throwing unsubscriber never leaks sibling listeners.

2. **`apps/web/src/integration/{mobile-layout-api,quality-api,touch-api}.ts` + tests:**
   - Guarded `mobileLayoutUiApi` and `touchUiApi` against missing/non-array `app.flags`.
   - Hardened `qualityUiApi.setQuality` (`'low' | 'high'` only) and wrapped `app.onQualityChange` with a safe no-op fallback if absent or throwing.
   - Fixed `touchUiApi.isAiming()` where `doc.pointerLockElement === undefined` evaluated `!== null === true`; now uses `Boolean(doc?.pointerLockElement)` inside `try/catch`, plus argument/null checks for `setVirtualAction` and subscriptions.

3. **`apps/web/src/integration/shader-debug-overlay.ts` & `shader-debug-overlay.test.ts`:**
   - Guarded `formatDistanceM` against negative/non-finite distances and `buildGpuBudgetRows` against non-finite `budgetMs` / negative or `NaN` pass latencies.
   - Exported `shouldIgnoreShaderDebugKey` enforcing `isComposing`, Shadow DOM `composedPath()`, `[aria-modal="true"]`, `.aw-ui.aw-clean`, and `.aw-ui[hidden]`.
   - Clamped `hoverThrottleMs`, normalized probe coordinates, wrapped `app.exitPointerLock()`, auto-cancelled probing if modals open during hover/click, ignored `NaN`/`< 0` GPU histograms (capping custom passes at `64`), guarded callbacks after `stop()`, and isolated all cleanup hooks on teardown.

4. **`apps/web/src/integration/start-view-search.ts` & `start-view-overlooks.test.ts`:**
   - Added `isFinitePos`, `isValidRingDimensions`, and modular `safeWrappedAbsS` (`floorMod(pos.ts0, C / TILE_BASE_M)`) so extreme/overflowing `ts0` values (`1e305`) and degenerate `RingSpec` / `NaN` `waterLevelM` values degrade cleanly without throwing `fromAbsS` `RangeError` or overflowing `absS`.
   - Replaced `ds * ds + du * du < minSepSq` with overflow-free `Math.hypot(ds, du) < minSepM` in `isSeparated`.
   - Hardened `applyStartView` against non-finite `view.pos`/`view.look`, and closed both `MessageChannel` ports cleanly in `yieldToPage`.

## Verification

- `pnpm --filter @arcward/web lint` (`biome check .`, `373` files): **PASS** (`0` errors, `0` warnings)
- `pnpm --filter @arcward/web typecheck` (`tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.node.json`): **PASS**
- Targeted Vitest (`explore-api`, `mobile-layout-api`, `quality-api`, `touch-api`, `shader-debug-overlay`, `start-view-overlooks`, `start-view`): **7/7 files, 52/52 tests PASS** (`2.81s`)
- Full `@arcward/web` Node Vitest: **122/122 files, 569/569 tests PASS** (`6.17s`)
- `pnpm --filter @arcward/web build`: **PASS** (`755ms`)
- `node tools/check/src/cli.ts`: **PASS**
