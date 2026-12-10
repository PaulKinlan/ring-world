# 2026-12-10 — Fix `pr-quality-guards` `@media (forced-colors: active)` Rules in `ring-minimap` & `ringworld-flight`

- **Agent:** `[antigravity gemini-4-neon]` (`markings-ui`)
- **Branch:** `antigravity/fix-main-forced-colors-guards`

## Summary

Urgent `main`-green `pr-quality-guards` fix strictly inside `apps/web/src/ring-minimap/boot.ts` and `apps/web/src/ringworld-flight/tools-dock.ts`:

1. **`apps/web/src/ring-minimap/boot.ts`:**
   - Matched `:hover` and `[aria-pressed="true"]:hover` state specificity inside `@media (forced-colors: active)` for `.aw-rm-trigger`, `.aw-rm-zoom-btn`, and `.aw-rm-copy-btn` with `ButtonFace`/`ButtonText` & `Highlight`/`HighlightText`.
   - Added `:focus-visible { outline: 2px solid Highlight; }` inside `@media (forced-colors: active)`.
2. **`apps/web/src/ringworld-flight/tools-dock.ts`:**
   - Separated container rules (`Canvas`/`CanvasText`) from interactive button/link controls (`ButtonFace`/`ButtonText`) for `.aw-rf-pill`, `.aw-rf-btn`, `.aw-rf-close`, and `.aw-rf-tool-toggle`.
   - Matched `:hover` and `[data-active="true"]`/`[data-active="true"]:hover` specificity (`Highlight`/`HighlightText`) and added `:focus-visible { outline: 2px solid Highlight; }`.

## Verification

- `node tools/check/src/cli.ts`: **0 errors across `ring-minimap/` and `ringworld-flight/`**
- `biome check apps/web/src/ring-minimap/boot.ts apps/web/src/ringworld-flight/tools-dock.ts`: **PASS**
- `tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **PASS**
- `@arcward/web` Node Vitest (`ring-minimap`, `ringworld-flight`, `bundle-diet`): **PASS**
