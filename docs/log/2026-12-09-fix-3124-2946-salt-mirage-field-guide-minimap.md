# 2026-12-09 — Salt Mirage (`#3124` / `#3042`), Field Guide (`#3124` / `#3064`) & Ring Minimap (`#2946`) Fixes

- **Agent:** `[antigravity gemini-4-neon-high]` (`ui-craft`)
- **Branch:** `antigravity/fix-3124-2946-salt-mirage-field-guide-minimap`

## What Changed

1. **`packages/render/src/salt-mirage/{placement,pass,pass.test,pass.browser.test}.ts` (`Closes #3124`, `#3042`)**
   - Replaced invalid `ring?.gen` with real `RingSpec.generator` (`ring?.generator`) in `saltMirageBiomeMode` and updated unit + browser test fixtures to set `generator`.
   - Pre-allocated mutable `#aglResult`, `#syncResult`, and `packResult` slots on `SaltMirageCellCache` (`setSaltMirageResult(...)`) and removed the default `= {}` options allocation in `packSaltMirageInto(...)`, eliminating per-frame heap allocations inside `encode()`.
   - Applied 5-arg `applySharedColorViewport(pass, ctx.targets?.internalWidth, ctx.targets?.internalHeight, ctx.width, ctx.height)` on the standalone fallback render pass inside nested `try/finally`, and added unit tests verifying `cache.packResult` reuse, standalone HiFi-TAA viewport scaling, and `#passDesc` reuse.

2. **`apps/web/src/field-guide/{entries,boot,field-guide.test,field-guide.browser.test}.ts` (`Closes #3124`, `#3064`)**
   - Updated `@media (forced-colors: active)` to match `(0,2,0)` `:hover` and `:focus-visible` specificities across `.aw-fg-pill`, `.aw-fg-btn`, `.aw-fg-tab` (`ButtonFace` / `ButtonText`), `.aw-fg-copy-btn`, and `.aw-fg-tab[aria-selected="true"]` (`Highlight` / `HighlightText`), added `GrayText` for `.aw-fg-search::placeholder` and `:disabled` buttons, styled surfaces/cards/badges with `Canvas`/`CanvasText`, and added explicit `Highlight` `:focus-visible` outlines.
   - Replaced ad-hoc `Escape` handling with shared `shouldHandlePanelEscape(keyEv, escapeGuardDoc)` (guarding IME `isComposing || keyCode === 229`, repeat, modifiers, editable controls, higher/foreign `<dialog open>` / `[aria-modal="true"]`, and Clean View) plus `stopPropagation()`.
   - Added `getBoundingClientRect()` backdrop guard in `onDialogClick`, wired native `<dialog>` `'close'` listener (`onDialogClose` added and cleaned up in `stop()`), and guarded `pillBtn?.focus?.()` with `!isCleanViewActive(doc)` in both `setOpen(false)` and `onDialogClose()`.
   - Upgraded `FIELD_GUIDE_BIOME_PROFILES` and search placeholder from `18` -> `20` generators (`badlands-hoodoos-v1`, `glacial-lagoons-v1`) matching live `@arcward/worldgen` `listWorldGenerators()`, and replaced legacy habitat/horizon labels with neutral Arcward terminology (`Open Ring`, `Island Three`, `Deep Cylinder`, `Standard Open Ring`, `Open Ring Spinward Horizon`).
   - Added Node and Chromium CSSOM + modal lifecycle + 20-generator regression tests.

3. **`apps/web/src/ring-minimap/{boot,ring-minimap.browser.test}.ts` (`Closes #2946`)**
   - Added a complete `@media (forced-colors: active)` override block covering `.aw-rm-trigger` (`:hover` / `:focus-visible` with `ButtonFace` / `ButtonText` and `Highlight` focus outline), `.aw-rm-card` / readouts / badges (`Canvas` / `CanvasText`), `.aw-rm-bar-marker` / swatches (`Highlight` / `CanvasText`), and `forced-color-adjust: auto`.
   - Added Chromium `CSSMediaRule` assertions in `ring-minimap.browser.test.ts` (`0` edits to `world-lab/` or `flags/`).

## Verification
- `pnpm exec biome check packages/render/src/salt-mirage/ apps/web/src/field-guide/ apps/web/src/ring-minimap/`: PASS (12 files, 0 issues)
- `pnpm --filter @arcward/render exec tsc --noEmit` & `pnpm --filter @arcward/web exec tsc --noEmit`: PASS (0 errors)
- `pnpm --filter @arcward/render exec vitest run --project node src/salt-mirage/pass.test.ts`: PASS (1/1 file, 4/4 tests)
- `pnpm --filter @arcward/web exec vitest run --project node src/field-guide/ src/ring-minimap/`: PASS (2/2 files, 15/15 tests)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated --no-file-parallelism src/salt-mirage/pass.browser.test.ts src/wgsl/wgsl-compile.browser.test.ts`: PASS (2/2 files, 3/3 tests in 2.29s on Metal 3: `p50 = 0.0631 ms, p95 = 0.0907 ms, f16=true, sw=false, drawn=64`)
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated --no-file-parallelism src/field-guide/field-guide.browser.test.ts src/ring-minimap/ring-minimap.browser.test.ts`: PASS (2/2 files, 2/2 tests in 1.08s)
- `node tools/check/src/cli.ts`: PASS (16/16 checks)
- `pnpm --filter @arcward/web build`: PASS
