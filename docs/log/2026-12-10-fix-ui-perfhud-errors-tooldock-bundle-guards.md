# Session log: 2026-12-10 — Harden `perf-hud`, `errors`, and `tool-dock` UI panels

- **Agent:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Branch:** `antigravity/fix-ui-perfhud-errors-tooldock-bundle-guards`
- **Scope:** `packages/ui/src/panels/{errors,tool-dock,perf-hud}/**` (`11` code/test files + this log)

## What changed

1. **`packages/ui/src/panels/errors/panel.ts` & `panel.test.ts`:**
   - Made `sanitizeErrorText` surrogate-pair-safe so truncating at `MAX_ERROR_THREAD_LEN` / `MAX_ERROR_MSG_LEN` never leaves a lone high surrogate.
   - Guarded nullish `changed` in `render()` and isolated `invalidate()` in `try/catch`.
2. **`packages/ui/src/panels/tool-dock/{types,panel}.ts` & `panel.test.ts`:**
   - Made `cleanString` surrogate-pair-safe via `sliceSafe`; hardened `filterToolDockItems` with `!Array.isArray` and `ownProp` (`Object.hasOwn`).
   - Switched `dialog.aw-tooldock-dialog` width clamp from `100vw` to `100dvw`; isolated `isClean()`, `dialog.close()`, `dialog.showModal()`, `doc.dispatchEvent`, `doc.{add,remove}EventListener`, `focus()`, and `e.composedPath()` in `try/catch`.
3. **`packages/ui/src/panels/perf-hud/{quality,metrics,panel}.ts` & `{quality,metrics,panel}.test.ts`:**
   - Hardened `formatBackingResolution` with `own()` (`Object.hasOwn`) and surrogate-pair-safe `sliceSafe` truncation.
   - Hardened `MetricStore.add` with `!Array.isArray` and `own()` (`Object.hasOwn`) across `event`, `hist`, and `count` records; capped `queryQuality` search length (`MAX_QUALITY_SEARCH_CHARS = 4096`), made `sanitizeQualityLabel` surrogate-pair-safe, and guarded array `state.address` in `resolveSnapshotUrl`.
   - Fixed `TypeError` crash in `perf-hud/panel.ts` `records(null)` when a metric row is selected (`!Array.isArray(records)` + `Object.hasOwn` on record fields); added 5th Clean View CSS selector (`.aw-clean .aw-panel.aw-p-perf-hud`, zero `!important`), IME composition guard (`isComposing || keyCode === 229`) on `copyBox` `Escape`, headless `typeof requestAnimationFrame === 'function'` / `cancelAnimationFrame` guards, nullish `changed` guard in `render()`, and `try/catch` isolation across `api.getQualityInfo`, `api.subscribeQuality`, `unsubQuality`, `setQuality`, `toast`, `invalidate`, `ro.{observe,disconnect}`, and focus/selection calls.

## Verification

- `./node_modules/.bin/biome check packages/ui/src/panels/errors/ packages/ui/src/panels/tool-dock/ packages/ui/src/panels/perf-hud/`: **16 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/ui/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/vitest run --root packages/ui --project node`: **61/61 files, 276/276 PASS (`1.10 s`)**
- `./node_modules/.bin/vitest run --root packages/ui --project chromium-isolated src/panels/errors/panel.browser.test.ts src/panels/tool-dock/panel.browser.test.ts src/panels/perf-hud/panel.browser.test.ts`: **3/3 files, 16/16 PASS (`1.58 s`)**
