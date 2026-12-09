# 2026-12-09 — Ring Atlas (`#3103` / `#3048`) & Fast Travel (`#3036`) Forced-Colors, AA Contrast & Lifecycle Fixes

- **Agent:** `[antigravity gemini-flash-next]` (`ui-craft`)
- **Branch:** `antigravity/fix-3103-and-3036-ring-atlas-fast-travel`

## What Changed

1. **`apps/web/src/ring-atlas/{types.ts,boot.ts,ring-atlas.test.ts,ring-atlas.browser.test.ts}` (`Closes #3103`, `#3048`)**
   - Darkened `.aw-atlas-btn-primary:hover` and added `.aw-atlas-chip[aria-pressed="true"]:hover` at `#075985` (`>= 4.5:1` contrast over `#f8fafc`, removing `#0284c7`).
   - Updated `@media (forced-colors: active)` to match `(0,2,0)` `:hover` and `:focus-visible` specificities with `ButtonFace` / `ButtonText` on interactive buttons and chips (`.aw-atlas-trigger`, `.aw-atlas-btn`, `.aw-atlas-chip`), `Highlight` / `HighlightText` on `[aria-pressed="true"]` and `.aw-atlas-btn-primary`, `GrayText` on disabled buttons and `::placeholder` hints, `Field` / `FieldText` on `.aw-atlas-search-input` / `.aw-atlas-input` / `.aw-atlas-textarea`, `Canvas` / `CanvasText` on `.aw-atlas-dialog` / `.aw-atlas-sector-summary` / cards / readouts, and explicit `Highlight` `:focus-visible` outlines.
   - Exported `isAtlasCleanViewActive` and `shouldCloseRingAtlasOnEscape` in `types.ts` (reusing shared editability checks and `querySelectorAll` foreign/higher-modal detection across DOM order), applied full IME/`keyCode === 229`/repeat/modifier/editable/higher-modal/Clean-View capture `Escape` guards with `stopPropagation()`, and guarded `triggerBtn?.focus?.()` in both `setOpen(false)` and `onDialogClose()` with `!isAtlasCleanViewActive(doc)`.
   - Added Node and Chromium `CSSMediaRule` + lifecycle regression assertions.

2. **`apps/web/src/fast-travel/{boot.ts,fast-travel.test.ts,fast-travel.browser.test.ts}` (`#3036`)**
   - Updated `@media (forced-colors: active)` to match `(0,2,0)` `:hover` and `:focus-visible` specificities across `.aw-ft-pill`, `.aw-ft-btn`, `.aw-ft-btn-danger` (`ButtonFace` / `ButtonText`), `.aw-ft-btn-primary`, and `.aw-ft-btn[aria-pressed="true"]` (`Highlight` / `HighlightText`), switched `.aw-ft-input` from `Canvas`/`CanvasText` to `Field`/`FieldText` with `GrayText` `::placeholder`, styled `:disabled` with `GrayText`, added explicit `Highlight` `:focus-visible` outlines, and kept `forced-color-adjust: auto`.
   - Reset `open = false` in `stop()` so `ctrl.open` always clears on teardown even when closed while open.
   - Added Node and Chromium `CSSMediaRule` + `stop()` teardown assertions.

## Verification
- `pnpm exec biome check apps/web/src/ring-atlas/ apps/web/src/fast-travel/`: PASS (8 TS files, 0 issues)
- `pnpm --filter @arcward/web exec tsc --noEmit`: PASS (0 errors)
- `pnpm --filter @arcward/web exec vitest run --project node src/ring-atlas/ src/fast-travel/`: PASS (2/2 files, 16/16 tests)
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated --no-file-parallelism src/ring-atlas/ring-atlas.browser.test.ts src/fast-travel/fast-travel.browser.test.ts`: PASS (2/2 files, 2/2 tests in 4.73s)
- `node tools/check/src/cli.ts`: PASS (16/16 checks)
- `pnpm --filter @arcward/web build`: PASS
