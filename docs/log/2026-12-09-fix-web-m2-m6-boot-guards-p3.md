# 2026-12-09 — M2–M6 Boot & Hotkey Guard Fixes Part 3 (`antigravity/fix-web-m2-m6-boot-guards-p3`)

- **Tool / Model:** `[antigravity hydrogen-l-tf-high]`
- **Branch:** `antigravity/fix-web-m2-m6-boot-guards-p3`
- **Issue refs:** `Refs #1644, #1844`

## What Was Fixed

Audited final 9 M2–M6 runtime modules under `apps/web/src/{arch-sightlines,caves-lighting,ecology,fauna,lore-decoder,scale-guide,survival,system-space,weather}/` (`0` edits to existing `*.test.ts`, `flag-hub/*`, Part 1/2 modules, `index.ts`, `public.ts`, or `packages/core`):

1. [`apps/web/src/caves-lighting/hud.ts`](../../apps/web/src/caves-lighting/hud.ts) (`isCavesCleanViewActive`) & [`apps/web/src/weather/boot.ts`](../../apps/web/src/weather/boot.ts) (`shouldIgnoreWeatherHotkey`)
   - Fixed `doc.querySelector?.('.aw-ui.aw-clean') !== null` returning `true` (`undefined !== null`) when `doc.querySelector` is omitted on minimal docs.
   - Added `e.isComposing || e.keyCode === 229`, Shadow DOM `e.composedPath()[0]` editable guard inside `try/catch`, `[aria-modal="true"]:not([hidden])`, and `try/catch` fall-through around `doc.querySelector` in `shouldIgnoreWeatherHotkey`.
2. [`apps/web/src/caves-lighting/boot.ts`](../../apps/web/src/caves-lighting/boot.ts) (`shouldIgnoreCavesHotkey`)
   - Added `e.isComposing || e.keyCode === 229`, Shadow DOM `composedPath()[0]`, and `try/catch` around `doc.querySelector` (preserving `html.aw-clean` and `hasOpenModalDialog`).
3. [`apps/web/src/fauna/guide.ts`](../../apps/web/src/fauna/guide.ts) (`shouldIgnoreFaunaGuideHotkey`)
   - Added `e.isComposing || e.keyCode === 229`, Shadow DOM `composedPath()[0]`, `[aria-modal="true"]:not([hidden])`, and `try/catch` around `doc.querySelectorAll` / `doc.querySelector`.
4. [`apps/web/src/survival/boot.ts`](../../apps/web/src/survival/boot.ts) (`shouldIgnoreSurvivalHotkey`) & [`apps/web/src/system-space/boot.ts`](../../apps/web/src/system-space/boot.ts) (`shouldIgnoreSystemSpaceHotkey`)
   - Added `e.isComposing || e.keyCode === 229` and Shadow DOM `composedPath()[0]` editable-target checks inside `try/catch`.
5. [`apps/web/src/ecology/boot.ts`](../../apps/web/src/ecology/boot.ts) (`shouldIgnoreEcologyHotkey`), [`apps/web/src/lore-decoder/boot.ts`](../../apps/web/src/lore-decoder/boot.ts) (`shouldIgnoreLoreHotkey`), & [`apps/web/src/arch-sightlines/math.ts`](../../apps/web/src/arch-sightlines/math.ts) (`shouldIgnoreToggleEvent`)
   - Added `keyCode === 229` and guarded `composedPath()` inside `try/catch`.
6. [`apps/web/src/scale-guide/boot.ts`](../../apps/web/src/scale-guide/boot.ts) (`shouldIgnoreScaleGuideHotkey`)
   - Reused `hasOpenModalDialog` and `isEditableKeyTarget` from `../keyboard-guards.ts`, added `e.keyCode === 229`, guarded `composedPath()` inside `try/catch`, and moved `hasOpenModalDialog(doc)` and `documentElement.classList.contains('aw-clean')` ahead of `querySelector`.
7. [`apps/web/src/m2-m6-boot-guards-p3.test.ts`](../../apps/web/src/m2-m6-boot-guards-p3.test.ts)
   - Added dedicated regression tests (`0` edits to existing `*.test.ts`, `0` raw `performance.now()`).

## Verification

- `npx biome check --write apps/web/src/arch-sightlines/math.ts apps/web/src/caves-lighting/boot.ts apps/web/src/caves-lighting/hud.ts apps/web/src/ecology/boot.ts apps/web/src/fauna/guide.ts apps/web/src/lore-decoder/boot.ts apps/web/src/scale-guide/boot.ts apps/web/src/survival/boot.ts apps/web/src/system-space/boot.ts apps/web/src/weather/boot.ts apps/web/src/m2-m6-boot-guards-p3.test.ts` -> passed (`Checked 11 files in 40ms. Fixed 1 file.`).
- `pnpm --filter @arcward/web typecheck` -> passed (`exit 0`).
- `pnpm --filter @arcward/web exec vitest run --project node src/m2-m6-boot-guards-p3.test.ts src/arch-sightlines/ src/caves-lighting/ src/ecology/ src/fauna/ src/lore-decoder/ src/scale-guide/ src/survival/ src/system-space/ src/weather/` -> passed (`Test Files 19 passed (19)`, `Tests 83 passed (83)`).
- `node tools/check/src/cli.ts` -> passed (`repo checks passed: layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden`).
- `pnpm --filter @arcward/web run build` -> passed (`built in 1.03s`).
