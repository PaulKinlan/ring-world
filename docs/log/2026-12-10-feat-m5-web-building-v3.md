# 2026-12-10 — M5 Modular Shelter Building v3 (`apps/web/src/building/**`)

- **Agent:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Branch:** `antigravity/feat-m5-web-building-v3`
- **Tracking:** `Refs #1382`, `Refs #1370`, `Refs #2219`, `Refs #331` (board `#5185`)
- **Owned files touched:** `apps/web/src/building/biome-hints.ts`, `apps/web/src/building/enclosure.ts`, `apps/web/src/building/types.ts`, `apps/web/src/building/boot.ts`, `apps/web/src/building/enclosure.test.ts`, `apps/web/src/building/building-v3.browser.test.ts`, `docs/log/2026-12-10-feat-m5-web-building-v3.md` (zero edits to `apps/web/src/flags/`, `packages/core`, `packages/ui/`, `packages/sim/`, or `pnpm-lock.yaml`).

## What Changed

1. **O'Neill Option B `3L+3W` Multi-Tile `absS(pos)` Structural Glass-Bay Protection (`apps/web/src/building/enclosure.ts`):**
   - Updated `resolveBuildingOptionBStripCount(spec)` to normalize even (`bands: 6`), odd (`bands: 3`), AND defaulted/omitted `bands` on `generator === 'oneill-banded-v1'` -> `6` alternating strips (`3L+3W`), while keeping explicit Option A (`bands < 2`) and open Ringworlds at `0`.
   - Added `resolveBuildingOptionBPairCount(spec)` and `classifyBuildingOptionBStrip(spec, pos)` using multi-tile `absS(pos)` + `floorMod` to report `Glass Bay Protected (3L+3W) · Move to Land Strip N/3` vs `O'Neill 3L+3W · Land Strip N/3 Anchored`.
   - Preserved 100% of live `arcward:building-enclosure` (`BuildingEnclosureDetail`) fields and semantics.
2. **26 Curated Biome Material Hints (`>= 24` Live + `bioluminescent-fjords-v1` & `redwood-calderas-v1`) + Future `27+` Fallback (`apps/web/src/building/biome-hints.ts`):**
   - Added `BUILDING_BIOME_HINTS`, `BUILDING_HINT_GENERATORS`, and `resolveBuildingBiomeMaterialHint(spec)` covering all `24` live worldgen generators plus `bioluminescent-fjords-v1` and `redwood-calderas-v1`, with deterministic slug humanization fallback for future `27+` generators.
   - Exposed additive `getBiomeHint()` and `getStripInfo()` on `BuildingBridgeController`.
3. **Lazy In-Panel Hint Strip, Clean View (`body.aw-clean`), Isolated `NO_ACTIVE_DOC` Escape & Forced-Colors Parity (`apps/web/src/building/boot.ts`):**
   - Lazily mounts `.aw-bld-v3-hint` strictly inside existing `.aw-panel.aw-p-building` only when open (`0` nodes when closed, `0` new floating HUD pills) with ref-counted `<style id="aw-building-v3-styles">` (`BUILDING_V3_CSS`: zero `!important`, 4-selector Clean View hide, `@media (forced-colors: active)` `Canvas`/`CanvasText`/`Highlight` separation).
   - Added `body.aw-clean` to `shouldIgnoreBuildingHotkey` and isolated `NO_ACTIVE_DOC` editable guards across both `shouldIgnoreBuildingHotkey` and `shouldCloseBuildingOnEscape`.

## Verification & Measurements

- `./node_modules/.bin/biome check apps/web/src/building/`: `12` files, `0` issues.
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: `0` errors.
- `node tools/check/src/cli.ts`: **17/17 PASS**.
- Node Vitest (`boot.test.ts` 9/9, `enclosure.test.ts` 7/7 `0.0004 ms/call`, `render-bridge.test.ts` 3/3 `0.0056 ms`, `bundle-diet.test.ts` 3/3): **4/4 files, 22/22 PASS**.
- Real Chromium `1440×900` (`--project chromium-isolated src/building/building-v3.browser.test.ts`): **1/1 PASS** (`0 px` overlap inside `.aw-panel.aw-p-building`, `0` new floating pills, Option B glass-bay placement block + Land Strip placement + live `arcward:building-enclosure`, Clean View `body.aw-clean`, foreign `<dialog open>` + capture-phase `Escape`, ring swap to `bioluminescent-fjords-v1`, clean `stop()`).
- `./node_modules/.bin/vite build apps/web`: **PASS** (`2,047` modules, `4.37 s`).
