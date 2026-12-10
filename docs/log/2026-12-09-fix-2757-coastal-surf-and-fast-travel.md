# 2026-12-09 — Fix #2757: `coastal-surf` `syntheticHeightRaw` default & `NaN` guards + `fast-travel` address URLs, keyboard guards, dialog sync, backdrop & AA/forced-colors

- **Agent:** `[antigravity auto]` (`render-terrain`)
- **Branch:** `antigravity/fix-2757-coastal-surf-and-fast-travel`
- **Issue:** Closes `#2757` (post-merge fixes for merged `#2697` `coastal-surf` & `#2698` `fast-travel`)

## Changes

### 1. `packages/render/src/coastal-surf/` (`#2697` regressions)
- **`placement.ts` & `pass.ts`:**
  - Switched default height sampler and `setHeightSampler(null | undefined)` fallback from clamped `syntheticHeightAt` (`>= 0`, which caused 0 shoreline anchors in production) to unclamped **`syntheticHeightRaw`**.
  - Hardened `sampleWorldHeight` and `rebuildShorelineCache` to propagate `Number.NaN` instead of coercing non-finite heights to `-100 m`, rejecting cells where center or any of the 4 cardinal probes is non-finite so `NaN`/`±Infinity` never fabricate fake coastlines.
  - Normalized uniform `u[1]` with `floorMod(safeTime, 3600)` so negative `timeS` never emits negative/`-0` phase.
- **`pass.test.ts`:**
  - Added regression test verifying `packCoastalSurfInto(..., undefined, ...)`, default `new CoastalSurfPass()`, and `pass.setHeightSampler(null)` all detect real `syntheticHeightRaw` ocean-shoreline crossings (`anchorCount > 0`, `instanceCount > 0`, `lastDrawCalls === 1`) on `debugRing()`, and verifying `NaN` cardinal probes emit `0` anchors.

### 2. `apps/web/src/fast-travel/` (`#2698` regressions)
- **`model.ts`:**
  - Rewrote `buildBookmarkShareUrl` to format canonical `@arcward/address` URLs (`/r/<ring>/<sector>/<x>,<y>` or `/w/<ring>/<sector>/<x>,<y>` via `sectorOf` + `formatAddress`) preserving `/w/` vs `/r/`, `overrides`, `flags`, `gen`, fly `alt`, and `look`, so links round-trip cleanly through `parseAddress` & `placeFromAddress` (replacing unparsed `?s=...&u=...`).
  - Hardened `shouldToggleFastTravelKey` against `defaultPrevented`, `repeat`, `isComposing`, and `keyCode === 229`.
- **`boot.ts`:**
  - Wired shared `shouldHandlePanelEscape`, `isCleanViewActive`, and `isEditableKeyTarget` from `../keyboard-guards.ts` (`0` edits to `keyboard-guards.ts` or `packages/core`), using a self-dialog-excluding document delegate so our own `<dialog>` closes on `Escape` while still yielding to OTHER `<dialog open>`, `[aria-modal="true"]:not([hidden])`, IME (`isComposing || keyCode === 229`), editable/ARIA/Shadow DOM targets, modifiers/repeats, and Clean View (`html.aw-clean` / `.aw-ui.aw-clean`).
  - Hardened `Alt+Shift+2` toggle against full event `isEditableKeyTarget(e, doc)`, Clean View, and other open modals/ARIA modals.
  - Added `<dialog>` `'close'` listener (`onDialogClose`, cleaned up in `stop()`) syncing `open = false` & `aria-expanded = 'false'` and guarding `pillBtn.focus?.()` behind `!isCleanViewActive(doc)` so hidden triggers are never focused.
  - Fixed false backdrop-click close on dialog padding by setting `padding: 0` on `.aw-ft-dialog`, wrapping contents in `.aw-ft-surface { padding: 16px; }`, and checking `getBoundingClientRect()` inside `onDialogClick`.
  - Raised `.aw-ft-progress` contrast to `>= 4.5:1` WCAG 2.2 AA over white sky (`#f0f9ff` on `rgba(8, 22, 38, 0.94)` -> `~14.7:1`) and completed `@media (forced-colors: active)` coverage (`.aw-ft-progress`, `.aw-ft-kbd`, `.aw-ft-btn`, `.aw-ft-btn-danger`, `.aw-ft-status`, `.aw-ft-sub`, `.aw-ft-section-title`, `.aw-ft-card-meta`, `:focus-visible`, zero hex colors).
- **`fast-travel.test.ts`:**
  - Updated share URL test to prove exact `parseAddress` + `placeFromAddress` round-trip (`< 2 m` accuracy, `/w/` and `/r/` fly `alt`).
  - Added comprehensive unit regression test for `Alt+Shift+2`, capture `Escape`, `<dialog>` `'close'` sync, Clean View focus suppression, backdrop vs padding clicks, WCAG 2.2 AA `.aw-ft-progress` contrast, and `@media (forced-colors: active)`.

## Verification

- `pnpm exec biome check packages/render/src/coastal-surf/ apps/web/src/fast-travel/` — PASS (`8/8` files, `0` issues)
- `pnpm --filter @arcward/render exec tsc --noEmit` & `pnpm --filter @arcward/web exec tsc --noEmit` — PASS (`0` errors)
- `pnpm --filter @arcward/render exec vitest run --project node src/coastal-surf/` — PASS (`1/1` file, `4/4` tests)
- `pnpm --filter @arcward/web exec vitest run --project node src/fast-travel/` — PASS (`1/1` file, `7/7` tests)
- `node tools/check/src/cli.ts` — PASS (all 15 repo checks)
- `pnpm --filter @arcward/web build` — PASS (`1,557` modules)
