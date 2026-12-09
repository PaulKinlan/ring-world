# 2026-12-09 — Core Overlays & Controls Runtime Guard Fixes (`antigravity/fix-web-core-overlays-guards`)

- **Tool / Model:** `[antigravity hydrogen-l-tf-high]`
- **Branch:** `antigravity/fix-web-core-overlays-guards`
- **Issue refs:** `Refs #1644, #1844`

## What Was Fixed

Audited core overlays and control bridges (`0` edits to existing `*.test.ts`, `flag-hub/*`, `skeleton/*`, `workers/*`, Part 1–3 modules, `index.ts`, `public.ts`, or `packages/core`):

1. [`apps/web/src/postcard/overlay.ts`](../../apps/web/src/postcard/overlay.ts) (`onKeyDown`)
   - Reused `hasOpenModalDialog` and `isEditableKeyTarget` from `../keyboard-guards.ts`, added `e.isComposing || e.keyCode === 229`, Shadow DOM `composedPath()[0]` check inside `try/catch`, `[aria-modal="true"]:not([hidden])` and `.aw-clean` suppression for `KeyP`, and `try/catch` fall-through around `doc.querySelector`.
2. [`apps/web/src/overlooks/boot.ts`](../../apps/web/src/overlooks/boot.ts) (`shouldIgnoreOverlookHotkey`)
   - Added `ev.keyCode === 229`, guarded `ev.composedPath()` inside `try/catch`, moved `doc.documentElement.classList.contains('aw-clean')` ahead of `querySelector`, and wrapped `doc.querySelector(...)` in `try/catch` fall-through.
3. [`apps/web/src/quick-jump/boot.ts`](../../apps/web/src/quick-jump/boot.ts) (`resolveQuickJumpKeyAction`, `hasOpenModalDialog`, `isCleanViewActive`)
   - Added `ev.keyCode === 229`, guarded `ev.composedPath()` inside `try/catch`, and wrapped `d.querySelector(...)` in `try/catch` fall-through so throwing stub selectors never break `KeyT`/`Escape` or editable guards.
4. [`apps/web/src/integration/shader-debug-overlay.ts`](../../apps/web/src/integration/shader-debug-overlay.ts) (`isEditableOrModalBlocked`, `isOverlayBlocked`)
   - Added `e.keyCode === 229`, guarded `e.composedPath()` inside `try/catch`, and wrapped `querySelector('[aria-modal="true"]:not([hidden])')` in `try/catch` (preserving intentional Clean View operation).
5. [`apps/web/src/survey-callouts/boot.ts`](../../apps/web/src/survey-callouts/boot.ts) (`shouldIgnoreSurveyCalloutsHotkey`) & [`apps/web/src/chord-drive/boot.ts`](../../apps/web/src/chord-drive/boot.ts) (`shouldIgnoreChordHotkey`)
   - Added `keyCode === 229` and guarded `composedPath()` inside `try/catch`.
6. [`apps/web/src/core-overlays-guards.test.ts`](../../apps/web/src/core-overlays-guards.test.ts)
   - Added dedicated regression tests (`0` edits to existing `*.test.ts`, `0` raw `performance.now()`).

## Verification

- `npx biome check --write apps/web/src/postcard/overlay.ts apps/web/src/overlooks/boot.ts apps/web/src/quick-jump/boot.ts apps/web/src/integration/shader-debug-overlay.ts apps/web/src/survey-callouts/boot.ts apps/web/src/chord-drive/boot.ts apps/web/src/core-overlays-guards.test.ts` -> passed (`Checked 7 files in 15ms. No fixes applied.`).
- `pnpm --filter @arcward/web typecheck` -> passed (`exit 0`).
- `pnpm --filter @arcward/web exec vitest run --project node src/core-overlays-guards.test.ts src/chord-drive/ src/overlooks/ src/postcard/ src/quick-jump/ src/survey-callouts/ src/integration/shader-debug-overlay.test.ts` -> passed (`Test Files 10 passed (10)`, `Tests 43 passed (43)`).
- `node tools/check/src/cli.ts` -> passed (`repo checks passed: layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden`).
- `pnpm --filter @arcward/web run build` -> passed (`built in 888ms`).
