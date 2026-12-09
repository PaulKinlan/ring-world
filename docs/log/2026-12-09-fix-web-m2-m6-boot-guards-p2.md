# 2026-12-09 — M2–M6 Boot & Hotkey Guard Fixes Part 2 (`antigravity/fix-web-m2-m6-boot-guards-p2`)

- **Tool / Model:** `[antigravity hydrogen-l-tf-high]`
- **Branch:** `antigravity/fix-web-m2-m6-boot-guards-p2`
- **Issue refs:** `Refs #1644, #1844`

## What Was Fixed

Audited remaining untouched M2–M6 runtime modules under `apps/web/src/{building,digging,echo-stones,models,presence,thermals,transit}/` (`0` edits to existing `*.test.ts`, `flag-hub/*`, `artifacts/`, `cairns/`, `journal/`, `gear/`, `world-markings/`):

1. [`apps/web/src/digging/boot.ts`](../../apps/web/src/digging/boot.ts)
   - Fixed `doc.querySelector?.('.aw-ui.aw-clean') !== null` returning `true` (`undefined !== null`) when `doc.querySelector` is absent on minimal docs (`shouldIgnoreDiggingHotkey`).
   - Added `e.isComposing || e.keyCode === 229`, Shadow DOM `e.composedPath()[0]` editable guard inside `try/catch`, `[aria-modal="true"]:not([hidden])`, and `try/catch` fall-through around `doc.querySelector`.
   - Added `.catch(() => {})` on `store.flush()` on ring change and `stop()` teardown, plus `try/catch` around `store.dispose()`.
2. [`apps/web/src/thermals/boot.ts`](../../apps/web/src/thermals/boot.ts) (`shouldIgnoreThermalsHotkey`)
   - Fixed `doc.querySelector?.('.aw-ui.aw-clean') !== null` (`undefined !== null`) on minimal docs, added `e.isComposing || e.keyCode === 229`, Shadow DOM `e.composedPath()[0]`, `[aria-modal="true"]:not([hidden])`, and `try/catch` fall-through.
3. [`apps/web/src/building/boot.ts`](../../apps/web/src/building/boot.ts) (`shouldIgnoreBuildingHotkey`)
   - Added `e.isComposing || e.keyCode === 229`, Shadow DOM `e.composedPath()[0]`, `[aria-modal="true"]:not([hidden])`, and `try/catch` around `doc.querySelector`.
4. [`apps/web/src/echo-stones/boot.ts`](../../apps/web/src/echo-stones/boot.ts)
   - Added `e.isComposing || e.keyCode === 229`, Shadow DOM `e.composedPath()[0]`, `[aria-modal="true"]:not([hidden])`, and `try/catch` around `doc.querySelector` in `shouldIgnoreEchoStoneHotkey`.
   - Added `.catch(() => {})` on `store.flush()` on ring change and `stop()` teardown, plus `try/catch` around `store.dispose()`.
5. [`apps/web/src/presence/boot.ts`](../../apps/web/src/presence/boot.ts) (`shouldIgnorePresenceHotkey`)
   - Reused `hasOpenModalDialog` and `isEditableKeyTarget` from `../keyboard-guards.ts`, added `e.keyCode === 229`, guarded `e.composedPath()` inside `try/catch`, and checked `hasOpenModalDialog(doc)` + `documentElement.classList.contains('aw-clean')` ahead of `querySelector`.
6. [`apps/web/src/transit/boot.ts`](../../apps/web/src/transit/boot.ts) (`shouldIgnoreTransitHotkey`)
   - Added `e.keyCode === 229` and guarded `e.composedPath()` inside `try/catch`.
7. [`apps/web/src/m2-m6-boot-guards-p2.test.ts`](../../apps/web/src/m2-m6-boot-guards-p2.test.ts)
   - Added dedicated regression tests (`0` edits to existing `*.test.ts`, `0` raw `performance.now()`).

## Verification

- `npx biome check --write apps/web/src/building/boot.ts apps/web/src/digging/boot.ts apps/web/src/echo-stones/boot.ts apps/web/src/presence/boot.ts apps/web/src/thermals/boot.ts apps/web/src/transit/boot.ts apps/web/src/m2-m6-boot-guards-p2.test.ts` -> passed (`Checked 7 files in 36ms. No fixes applied.`).
- `pnpm --filter @arcward/web typecheck` -> passed (`exit 0`).
- `pnpm --filter @arcward/web exec vitest run --project node src/m2-m6-boot-guards-p2.test.ts src/building/ src/digging/ src/echo-stones/ src/presence/ src/thermals/ src/transit/` -> passed (`Test Files 13 passed (13)`, `Tests 64 passed (64)`).
- `node tools/check/src/cli.ts` -> passed (`repo checks passed: layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden`).
- `pnpm --filter @arcward/web run build` -> passed (`built in 1.19s`).
