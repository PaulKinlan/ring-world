# 2026-12-10 — M5 Field Gear, Torch & Shelter Beacon v3 (`apps/web/src/gear/**`)

- **Agent:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Branch:** `antigravity/feat-m5-web-gear-v3`
- **Tracking:** `Refs #1472`, `Refs #1439`, `Refs #2219`, `Refs #331` (board `#5220`)
- **Owned files touched:** `apps/web/src/gear/biome-tuning.ts`, `apps/web/src/gear/bridge.ts`, `apps/web/src/gear/index.ts`, `apps/web/src/gear/gear.test.ts`, `apps/web/src/gear/gear.browser.test.ts`, `docs/log/2026-12-10-feat-m5-web-gear-v3.md` (zero edits to `apps/web/src/flags/`, `packages/core`, `packages/ui/`, `packages/sim/`, or `pnpm-lock.yaml`).

## What Changed

1. **O'Neill Option B `3L+3W` Multi-Tile `absS(pos)` Structural Glass-Bay Beacon Guard (`apps/web/src/gear/bridge.ts`):**
   - Added `resolveGearOptionBStripCount(spec)` and `resolveGearOptionBPairCount(spec)` normalizing even (`bands: 6`), odd (`bands: 3`), AND defaulted/omitted `bands` on `generator === 'oneill-banded-v1'` -> `6` alternating strips (`3L+3W`), while keeping Option A (`bands < 2`) and open Ringworlds at `0`.
   - Upgraded `isGearPosOnOptionBWindow(spec, pos)` with multi-tile `absS(pos)` + `floorMod` and a `1.5%` strip-seam margin so shelter beacons anchor strictly on solid Land Strips and never on recessed glass bays.
   - Added `classifyGearBeaconAnchor(spec, pos)` (`Glass Bay Protected (3L+3W) · Anchor on Land Strip N/3` vs `O'Neill 3L+3W · Land Strip N/3 Beacon Ready`).
   - Preserved 100% of live `arcward:gear-beacon-deployed` (`{ ringKey, pos, label }`) wire contracts.
2. **26 Curated Generator Cloak, Torch & Beacon Tunings + Future `27+` Fallback (`apps/web/src/gear/biome-tuning.ts`):**
   - Added `GEAR_BIOME_TUNINGS`, `GEAR_TUNING_GENERATORS`, and `resolveGearBiomeTuning(spec)` covering all `24` live worldgen generators plus `bioluminescent-fjords-v1` and `redwood-calderas-v1`, with deterministic slug humanization fallback for future `27+` generators.
   - Exposed additive `getBiomeTuning()` and `getBeaconAnchorInfo()` on `GearBridgeController`.
3. **Lazy In-Dialog Tuning Strip, 4-Selector Clean View (`body.aw-clean`), Capture-Phase `Escape` (`NO_ACTIVE_DOC`) & Forced-Colors Parity (`apps/web/src/gear/bridge.ts`, `index.ts`):**
   - Lazily mounts `.aw-gear-v3-strip` strictly inside existing `dialog.aw-gear-dialog` only when open (`0` nodes when closed, `0` new floating HUD pills) with ref-counted `<style id="aw-gear-v3-styles">` (`GEAR_V3_CSS`: zero `!important`, 4-selector Clean View hide covering `.aw-panel.aw-p-gear` & `.aw-gear-v3-strip`, `@media (forced-colors: active)` `Canvas`/`CanvasText`/`Highlight` separation).
   - Added `body.aw-clean` and isolated `NO_ACTIVE_DOC` editable guards across `shouldIgnoreGearHotkey`, `shouldIgnoreVisorHotkey`, and capture-phase `shouldCloseGearOnEscape` (guarding IME `isComposing`/`keyCode === 229`, modifiers, `defaultPrevented`, `repeat`, Clean View, and stacked foreign `<dialog open>` / `[aria-modal="true"]`).

## Verification & Measurements

- `./node_modules/.bin/biome check apps/web/src/gear/`: `8` files, `0` issues.
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: `0` errors.
- `node tools/check/src/cli.ts`: **17/17 PASS**.
- Node Vitest (`gear.test.ts` 11/11 `refresh = 0.00078 ms/call`, `render-bridge.test.ts` 4/4, `bundle-diet.test.ts` 3/3): **3/3 files, 18/18 PASS**.
- Real Chromium `1440×900` (`--project chromium-isolated src/gear/gear.browser.test.ts`): **2/2 PASS** (`0 px` overlap inside `dialog.aw-gear-dialog`, `0` new floating pills, defaulted Option B glass-bay beacon refusal + Land Strip deployment emitting exact `{ pos, label }`, Clean View `body.aw-clean`, stacked foreign `<dialog open>` + capture-phase `Escape`, ring swap to `redwood-calderas-v1`, clean `stop()`).
- `./node_modules/.bin/vite build apps/web`: **PASS**.
