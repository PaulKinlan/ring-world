# 2026-12-09 — fix(ui/field-journal,script-decoder,survival): modal dialog pointer-lock release and survival forced-colors / reduced-motion rules (`#1510`)

- **Tool / model:** `antigravity gemini-4-neon`
- **Issue:** `#1510`
- **Branch:** `antigravity/fix-1510-ui-final-dialog-a11y`

## Problem

Completing the full audit across all 34 `packages/ui/src/panels/**` panels (`#1294`, `#1407`, `#1467`):
1. **`packages/ui/src/panels/field-journal/panel.ts`**: `openDialog()` never called `ctx.api.exitPointerLock?.()` (or `doc.exitPointerLock()`) or `ctx.api.releaseGameInput?.()`.
2. **`packages/ui/src/panels/script-decoder/panel.ts`**: `panel.mount({ el })` discarded `api` and `openDialog()` never called `exitPointerLock` / `releaseGameInput`.
3. **`packages/ui/src/panels/survival/panel.ts`**: `@media (forced-colors: active)` omitted explicit `Canvas`/`CanvasText` and `ButtonFace`/`ButtonText` system colors, and omitted `@media (prefers-reduced-motion: reduce)`.

## Changes

- Added `exitPointerLock` (falling back to `doc.pointerLockElement && doc.exitPointerLock()`) and `releaseGameInput?.()` calls inside `openDialog()` in `field-journal/panel.ts` and `script-decoder/panel.ts` (with backward-compatible optional `opts?: ScriptDecoderMountOptions` wired from `panel.mount({ el, api })`).
- Completed `@media (forced-colors: active)` and `@media (prefers-reduced-motion: reduce)` in `survival/panel.ts`.
- Added Chromium regression tests in `field-journal.browser.test.ts`, `script-decoder.browser.test.ts`, and `survival.browser.test.ts`.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now`)
- `@arcward/ui` `tsc --noEmit`: PASS
- `@arcward/ui` `biome check packages/ui`: PASS (`161` files, `0` issues)
- `@arcward/ui` Chromium (`field-journal`, `script-decoder`, `survival`): **3/3 files, 9/9 tests PASS** (`2.10 s`)
