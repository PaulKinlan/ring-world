# Session Log — 2026-12-10 — M3/M4 Fauna & Field Guide v3 (`apps/web/src/fauna/**`)

- **Agent:** `[antigravity gemini-4-neon]` (`markings-ui`)
- **Branch:** `antigravity/feat-fauna-v3`
- **Scope (`6` files, strictly inside `apps/web/src/fauna/**` + log):**
  - `apps/web/src/fauna/habitat-flavor.ts`
  - `apps/web/src/fauna/guide.ts`
  - `apps/web/src/fauna/boot.ts`
  - `apps/web/src/fauna/habitat-flavor.test.ts`
  - `apps/web/src/fauna/fauna-guide.browser.test.ts`
  - `docs/log/2026-12-10-feat-fauna-v3.md`

## What Changed

1. **O'Neill Option B `3L+3W` Habitat Honesty & 26+ Generator Fauna Flavor (`habitat-flavor.ts`, `guide.ts`, `boot.ts`):**
   - Added pure `resolveFaunaBiomeFlavor`, `classifyFaunaHabitatStrip`, and `resolveFaunaHabitatContext` covering all `24` live built-in generators plus proactive entries for `bioluminescent-fjords-v1` & `redwood-calderas-v1` (`26` curated profiles) and a title-cased fallback for `27+` slugs, wrapping `optionBFaunaWindowPairCount` / `isPosOnOptionBGlass` across even `6`, odd `3`, and defaulted `oneill-banded-v1` (`3L+3W`).
   - Enriched Creature Field Guide `habitatHint` entries with the ring's biome habitat noun, exposed additive `getHabitatContext()` on `FaunaGuideBridge`, and surfaced additive Option B & biome flavor fields (`onOptionBGlass`, `habitatLabel`, `biomeGeneratorId`, `biomeFaunaFlavor`) on `FaunaStatusSnapshot`.
   - Upgraded `ECOLOGY_MIGRATION_EVENT` and `FAUNA_CALL_REQUEST_EVENT` listeners in `boot.ts` to `{ passive: true }` `WeakSet<Event>`-deduplicated `win + doc` listeners with full teardown in `stop()`.
2. **4-Selector Clean View, `NO_ACTIVE_DOC` Escape Isolation & Complete Forced-Colors Parity (`habitat-flavor.ts`, `guide.ts`):**
   - Hardened `shouldIgnoreFaunaGuideHotkey` with `e.keyCode === 229`, `isFaunaCleanViewActive` (`html.aw-clean`, `body.aw-clean`, `.aw-ui.aw-clean`, `.aw-clean`), and `[aria-modal="true"]:not([hidden])`.
   - Added `NO_ACTIVE_DOC`-isolated capture-phase `Escape` handler (`shouldCloseFaunaGuideOnEscape`, detached in `stop()`) closing topmost `dialog.aw-fguide-dialog` while respecting IME, modifiers, Clean View, and stacked foreign modals.
   - Added ref-counted `<style data-aw-fauna-guide-hygiene>` (`FAUNA_GUIDE_HYGIENE_CSS`, zero `!important`, zero `.aw-ui[hidden]`, 4-selector Clean View panel + dialog hide, `overscroll-behavior: contain`, complete `@media (forced-colors: active)`, removed cleanly on `stop()`).

## Verification

- `node tools/check/src/cli.ts`: **17/17 PASS**
- `biome check apps/web/src/fauna`: **10 files, 0 issues**
- `tsc -p apps/web/tsconfig.json --noEmit` & `tsc -p apps/web/tsconfig.node.json --noEmit`: **0 errors**
- `@arcward/web` Node Vitest (`habitat-flavor.test.ts`, `boot.test.ts`, `calls.test.ts`, `guide.test.ts`, `bundle-diet.test.ts`): **5/5 files, 19/19 PASS** (`guide` `0.0216 ms`, `calls` `0.00387 ms`, `boot` `0.4184 ms`)
- `@arcward/web` real Chromium `1440×900` (`--project chromium-isolated src/fauna/fauna-guide.browser.test.ts`): **1/1 PASS (`149 ms`, `0 px` HUD overlap, Option B & biome flavor, Clean View, Escape isolation, forced-colors)**
- `vite build apps/web`: **PASS**
