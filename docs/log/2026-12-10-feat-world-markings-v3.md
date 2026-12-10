# Session Log — 2026-12-10 — M4 World Markings & Wayfinding v3 (`apps/web/src/world-markings/**`)

- **Agent:** `[antigravity gemini-4-neon]` (`markings-ui`)
- **Branch:** `antigravity/feat-world-markings-v3`
- **Scope (`5` files, strictly inside `apps/web/src/world-markings/**` + log):**
  - `apps/web/src/world-markings/wayfinding.ts`
  - `apps/web/src/world-markings/boot.ts`
  - `apps/web/src/world-markings/wayfinding.test.ts`
  - `apps/web/src/world-markings/wayfinding.browser.test.ts`
  - `docs/log/2026-12-10-feat-world-markings-v3.md`

## What Changed

1. **O'Neill Option B `3L+3W` Multi-Tile `absS(pos)` Glass-Bay Placement Protection (`wayfinding.ts`, `boot.ts`):**
   - Added pure `resolveMarkingsOptionBStripCount`, `resolveMarkingsOptionBPairCount`, `resolveMarkingsSafeAbsS`, `classifyMarkingsHabitatStrip`, `isMarkingsOnOptionBGlassBay`, and `formatMarkingsGlassBayRejectMessage` — normalizing even `bands: 6`, odd `bands: 3`, and defaulted `generator: 'oneill-banded-v1'` (omitted `bands`) -> `6` strips (`3L+3W`), while returning `0` on Open Rings & Option A (`bands: 1`).
   - Wired directly into `attachWorldMarkings` (`detail.type === 'stamp'`): rejects stamping when either the sampled hit surface or player position sits over an O'Neill Option B structural glass bay (`obs.event('markings.rejected', { reason: 'option-b-glass-bay' })`), guiding explorers onto solid land strips.
2. **26 Curated Built-In Generator Mineral Pigment & Surface Flavor + Future Fallback (`wayfinding.ts`, `boot.ts`):**
   - Added `resolveMarkingsBiomeFlavor(spec)` covering all 24 live built-in generators PLUS proactive entries for `bioluminescent-fjords-v1` & `redwood-calderas-v1` (26 curated profiles) and a title-cased fallback for future `27+` generator slugs.
   - Enriched stamp confirmation copy with the generator's `surfaceNoun`, added `getWayfindingContext()` on `WorldMarkingsController`, and emitted passive `arcward:world-markings-wayfinding` (`WORLD_MARKINGS_WAYFINDING_EVENT`) with zero new floating HUD pills.
3. **4-Selector Clean View, `NO_ACTIVE_DOC` Escape Isolation & Complete Forced-Colors Parity (`wayfinding.ts`, `boot.ts`):**
   - Upgraded `shouldIgnoreMarkingsHotkey` with `isMarkingsCleanViewActive` (`html.aw-clean`, `body.aw-clean`, `.aw-ui.aw-clean`, `.aw-clean`).
   - Added `NO_ACTIVE_DOC`-isolated capture-phase `Escape` guard (`shouldCloseMarkingsDialogOnEscape`) checking owner doc, non-composing/unmodified `Escape`, Clean View, and topmost `.aw-markings-dialog` (detached cleanly in `stop()`).
   - Added ref-counted `<style data-aw-world-markings-hygiene>` (`WORLD_MARKINGS_HYGIENE_CSS`, zero `!important`, zero `.aw-ui[hidden]`) hiding open `dialog.aw-markings-dialog` under all 4 Clean View selectors, adding `overscroll-behavior: contain`, and guaranteeing complete `@media (forced-colors: active)` coverage (`Canvas`/`CanvasText`/`ButtonFace`/`ButtonText`/`Highlight`/`GrayText`), removed cleanly on `stop()`.

## Verification

- `node tools/check/src/cli.ts`: **17/17 PASS**
- `biome check apps/web/src/world-markings`: **8 files, 0 issues**
- `tsc -p apps/web/tsconfig.json --noEmit` & `tsc -p apps/web/tsconfig.node.json --noEmit`: **0 errors**
- `@arcward/web` Node Vitest (`wayfinding.test.ts`, `store.test.ts`, `render-bridge.test.ts`, `flags/world-markings.test.ts`, `skeleton/bundle-diet.test.ts`): **5/5 files, 21/21 PASS**
- `@arcward/web` real Chromium `1440×900` (`wayfinding.browser.test.ts`, `flags/world-markings.browser.test.ts`): **2/2 files, 2/2 PASS (`34 ms`, `59 ms`, `0 px` HUD overlap, Clean View & forced-colors verified)**
- `vite build apps/web`: **PASS (`2,047` modules, `2.52 s`)**
