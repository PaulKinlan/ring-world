# 2026-12-09 — M2–M6 Boot & Hotkey Guard Fixes (`antigravity/fix-web-m2-m6-boot-and-ui-guards`)

- **Tool / Model:** `[antigravity hydrogen-l-tf-high]`
- **Branch:** `antigravity/fix-web-m2-m6-boot-and-ui-guards`
- **Issue refs:** `Refs #1644, #1844`

## What Was Fixed

Audited untouched M2–M6 runtime modules under `apps/web/src/{artifacts,cairns,journal,gear,world-markings}/` (`0` edits to existing `*.test.ts` files, `flag-hub/*`, or unrelated flags):

1. [`apps/web/src/gear/bridge.ts`](../../apps/web/src/gear/bridge.ts) (`shouldIgnoreShiftHotkey`)
   - Fixed `doc.querySelector?.('.aw-ui.aw-clean') !== null` returning `true` (`undefined !== null`) when `doc.querySelector` is omitted on minimal stub documents.
   - Added `e.isComposing || e.keyCode === 229`, Shadow DOM `e.composedPath()[0]` editable-target checks inside `try/catch`, `[aria-modal="true"]:not([hidden])`, and `try/catch` fall-through around `doc.querySelector`.
2. [`apps/web/src/artifacts/boot.ts`](../../apps/web/src/artifacts/boot.ts)
   - Reused `hasOpenModalDialog` and `isEditableKeyTarget` from `../keyboard-guards.ts` (`shouldIgnoreArtifactHotkey`), adding `e.isComposing || e.keyCode === 229`, Shadow DOM `composedPath()[0]` guard, `[aria-modal="true"]:not([hidden])`, and `try/catch` around `doc.querySelector` without blocking `html.aw-clean`.
   - Added `.catch(() => {})` on `store.flush()` during `stop()` so rejected persistence flushes never produce unhandled rejections during teardown.
3. [`apps/web/src/cairns/boot.ts`](../../apps/web/src/cairns/boot.ts) (`shouldIgnoreCairnHotkey`)
   - Reused `hasOpenModalDialog` and `isEditableKeyTarget` from `../keyboard-guards.ts`, added `e.keyCode === 229`, guarded `e.composedPath()` inside `try/catch`, and checked `doc.documentElement.classList.contains('aw-clean')` prior to `doc.querySelector(...)` so a throwing `querySelector` cannot bypass clean-mode suppression.
4. [`apps/web/src/journal/boot.ts`](../../apps/web/src/journal/boot.ts)
   - Reused `hasOpenModalDialog` and `isEditableKeyTarget` in `shouldIgnoreJournalHotkey`, added `e.keyCode === 229`, guarded `e.composedPath()` inside `try/catch`, and chained `.catch(() => {}).finally(() => safeCall(() => s.dispose()))` on `s.flush()` in `stop()`.
5. [`apps/web/src/world-markings/boot.ts`](../../apps/web/src/world-markings/boot.ts)
   - Added `e.keyCode === 229` and guarded `e.composedPath()` in `shouldIgnoreMarkingsHotkey`, and added `.catch(() => {})` on `store.flush()` during `stop()`.
6. [`apps/web/src/m2-m6-guards.test.ts`](../../apps/web/src/m2-m6-guards.test.ts)
   - Added dedicated regression coverage (`0` edits to existing `*.test.ts`, `0` raw `performance.now()`) exercising all fixed hotkey paths and rejected `store.flush()` teardowns.

## Verification

- `npx biome check --write apps/web/src/artifacts/boot.ts apps/web/src/cairns/boot.ts apps/web/src/journal/boot.ts apps/web/src/gear/bridge.ts apps/web/src/world-markings/boot.ts apps/web/src/m2-m6-guards.test.ts` -> passed (`Checked 6 files in 76ms. No fixes applied.`).
- `pnpm --filter @arcward/web typecheck` -> passed (`exit 0`).
- `pnpm --filter @arcward/web exec vitest run --project node src/m2-m6-guards.test.ts src/artifacts/ src/cairns/ src/journal/ src/gear/ src/world-markings/` -> passed (`Test Files 12 passed (12)`, `Tests 54 passed (54)`).
- `node tools/check/src/cli.ts` -> passed (`repo checks passed: layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden`).
- `pnpm --filter @arcward/web run build` -> passed (`built in 699ms`).
