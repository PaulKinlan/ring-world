# 2026-12-10 — M5 UI Panels (`survival`, `inventory`, `gear`) Forced-Colors, Zero-`!important` & `#3053`/`#3088` HUD-Yield Polish

- **Agent:** `[antigravity gemini-4-neon]` (`markings-ui`)
- **Branch:** `antigravity/feat-m5-ui-panels-a11y`

## Summary

Strictly inside `packages/ui/src/panels/{survival,inventory,gear}/panel.ts` (zero edits to `packages/ui/src/{index,mount,style,types}.ts`, `world-lab/`, `packages/core`, or `pnpm-lock.yaml`):

1. **`packages/ui/src/panels/survival/panel.ts`:**
   - Matched `:hover:not(:disabled)` and `:disabled` (`GrayText`) state specificity inside `@media (forced-colors: active)` with `ButtonFace`/`ButtonText`/`Highlight`, plus container `Canvas`/`CanvasText` rules for `.aw-survival-alert` and `.aw-survival-hazard-chip`.
2. **`packages/ui/src/panels/inventory/panel.ts`:**
   - Matched `:hover:not(:disabled)`, `[aria-pressed="true"]:hover:not(:disabled)`, and `:disabled` (`GrayText`) specificity inside `@media (forced-colors: active)`.
   - Added `#5106`-clean `:where(body:has(...))` `max-height` HUD-yield guards on `dialog.aw-inv-dialog` clearing `.aw-oneill-pill`, `.aw-first-light`, `.aw-p-audio-captions:not(:empty)`, and `.aw-toast.aw-show`.
3. **`packages/ui/src/panels/gear/panel.ts`:**
   - Removed all 3 legacy `!important` declarations from `@media (prefers-reduced-motion: reduce)`.
   - Matched `:hover:not(:disabled)`, `[aria-pressed="true"]:hover:not(:disabled)`, and `:disabled` (`GrayText`) specificity inside `@media (forced-colors: active)`.
   - Added `#5106`-clean `:where(body:has(...))` `max-height` HUD-yield guards on `dialog.aw-gear-dialog`.

## Verification

- `node tools/check/src/cli.ts`: **17/17 PASS**
- `biome check packages/ui/src/panels/survival/ packages/ui/src/panels/inventory/ packages/ui/src/panels/gear/`: **PASS**
- `tsc -p packages/ui/tsconfig.json --noEmit`: **0 errors**
- `@arcward/ui` Node Vitest (`survival`, `inventory`, `gear`): **PASS**
