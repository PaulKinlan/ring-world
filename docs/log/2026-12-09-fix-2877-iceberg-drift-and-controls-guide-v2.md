# 2026-12-09 — fix(render,web): post-merge regressions from #2816 and #2822 (Closes #2877)

Tool/model: `[antigravity hydrogen-l-tf-high]`

## What was done

1. **`packages/render/src/iceberg-drift/placement.ts` & `pass.test.ts`:**
   - Replaced all 24-bit `hashUnit(h >>> 4/8/16)` calls (which collapsed `jitterU`, `freeboardM`, and `phase01` to `[0, 1/256)` under `>>> 16`) with distinct full 32-bit salted `mixHashU32(h, salt)` mixing (`salts 101..709`) before `hashUnit(...)`.
   - Added Node regression test verifying uncollapsed `[0, 1)` range spread across `jitterU`, tabular & sea-ice `freeboardM`, `shelfDepthM`, `phase01`, and `ridgeSeed`, and printed `measureBudget` `normalisedMs` (`0.0126 ms`, `factor=1.00`).

2. **`apps/web/src/controls-guide/{bindings.ts,boot.ts,controls-guide.test.ts}`:**
   - Wired shared `shouldHandlePanelEscape`, `isCleanViewActive`, and `isEditableKeyTarget` from `../keyboard-guards.ts` into capture-phase `Escape` handling (`boot.ts`) and unified `hasCleanModeActive` -> `isCleanViewActive` / exported `hasOtherModalOpen` (`bindings.ts`) without modifying `keyboard-guards.ts`.
   - Escape now yields to stacked `<dialog open>` / visible `[aria-modal="true"]`, Clean View (`html.aw-clean` / `.aw-ui.aw-clean`), external editable controls, `defaultPrevented`, `repeat`, modifiers, and IME `229`, while still allowing `Escape` inside the dialog's own filter searchbox (`searchInputEl`).
   - Added `<dialog>` `'close'` event synchronization (`syncClosedUiState`), Clean View focus restoration guard (`restoreFocusIfVisible` skips `.focus()` when `isCleanViewActive(doc)` is true), `getBoundingClientRect()` bounds check on `dlg` click so clicking inside dialog padding does not dismiss the modal, and complete `@media (forced-colors: active)` styling (`ButtonFace`/`ButtonText`/`Canvas`/`CanvasText`/`GrayText`/`Highlight`/`HighlightText` + `:focus-visible` outline).
   - Added comprehensive unit test coverage in `controls-guide.test.ts`.

## Verification

- `pnpm exec biome check packages/render/src/iceberg-drift apps/web/src/controls-guide`
- `pnpm --filter @arcward/render exec tsc --noEmit && pnpm --filter @arcward/web exec tsc --noEmit`
- `pnpm --filter @arcward/render exec vitest run --project node src/iceberg-drift/` (`1` file, `6/6` tests PASS; `packIcebergDriftInto` warm `normalised=0.0126ms`)
- `pnpm --filter @arcward/web exec vitest run --project node src/controls-guide/ src/keyboard-guards.test.ts` (`2` files, `13/13` tests PASS)
- `node tools/check/src/cli.ts`
- `pnpm --filter @arcward/web build`
