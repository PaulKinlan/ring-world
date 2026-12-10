# 2026-12-10 — M4 Under-Floor Maglev & Rim-Wall Transit Ride v3 (`apps/web/src/transit/**`)

- **Agent:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Branch:** `antigravity/feat-m4-web-transit-v3`
- **Tracking:** `Refs #1355`, `Refs #1303`, `Refs #2219`, `Refs #331` (board `#5124`)
- **Owned files touched:** `apps/web/src/transit/flavor.ts`, `apps/web/src/transit/relay-bridge.ts`, `apps/web/src/transit/boot.ts`, `apps/web/src/transit/relay-bridge.test.ts`, `apps/web/src/transit/transit.browser.test.ts`, `docs/log/2026-12-10-feat-m4-web-transit-v3.md` (zero edits to `packages/core`, `packages/ui`, `apps/web/src/flags/`, or `pnpm-lock.yaml`).

## What Changed

1. **26 Curated Worldgen Generator Transit Corridor Flavors (`>= 24` Live + `bioluminescent-fjords-v1` & `redwood-calderas-v1`) + Future `27+` Fallback (`apps/web/src/transit/flavor.ts`):**
   - Added `TRANSIT_GENERATOR_FLAVORS`, `TRANSIT_FLAVOR_GENERATORS`, and `resolveWebTransitGeneratorFlavor(spec)` covering all `24` live `@arcward/worldgen` generators plus `bioluminescent-fjords-v1` & `redwood-calderas-v1` (`26` curated entries) and deterministic humanization fallback for future `27+` generator slugs.
2. **O'Neill Option B `3L+3W` Land-Strip Station Anchoring & Under-Floor Glass-Bay Crossing (`apps/web/src/transit/relay-bridge.ts`, `apps/web/src/transit/boot.ts`):**
   - Updated `resolveWebTransitOptionBBandPairs(spec)` to normalize even (`bands: 6`), odd (`bands: 3`), AND defaulted/omitted `bands` on `generator === 'oneill-banded-v1'` -> `3` (`3L+3W`), while returning `0` on Option A (`bands < 2`) and open rings.
   - Added zero-allocation `createWebTransitCorridorContext()` / `sampleWebTransitCorridorContextInto(...)` using multi-tile `absS(pos)` + `floorMod` to report `Under-Floor Glass-Bay Crossing · Pressure Shielded (3L+3W)` during active window-bay transits, `Glass-Bay Margin · Station Anchored to Land Strip N/3` near window seams, and `O'Neill 3L+3W · Land Strip N/3 Anchored` on solid Land Strips.
   - Extended `abort-ride` with `snapTransitArrivalToSafeLandStrip` so aborting mid-glass-bay crossing anchors disembarkation safely onto the nearest Land Strip.
   - Exposed additive `getCorridorContext()` on `TransitBootHandle` while preserving 100% of live `arcward:transit-ride` (`UiTransitRidePhase`) and `arcward:transit-relay-repaired` contracts.
3. **In-Dialog Corridor Strip, Clean View (`body.aw-clean`), Capture-Phase `Escape` (`noActiveDoc`) & Forced-Colors Parity (`apps/web/src/transit/boot.ts`):**
   - Added lazy in-dialog `.aw-tr-v3-strip` mounted strictly inside existing `dialog.aw-transit-dialog` (zero new floating HUD pills; zero DOM nodes when dialog is closed) with ref-counted `<style id="aw-transit-v3-styles">` (`TRANSIT_V3_CSS`: zero `!important`, `html.aw-clean`/`body.aw-clean`/`.aw-ui.aw-clean`, full `@media (forced-colors: active)` `Canvas`/`CanvasText`/`Highlight` parity).
   - Added `body.aw-clean` to `shouldIgnoreTransitHotkey` and added capture-phase `shouldCloseTransitOnEscape` guarding `defaultPrevented`, `repeat`, IME (`isComposing` / `keyCode === 229`), modifiers, editable inputs (`NO_ACTIVE_DOC` pattern), Clean View, and higher stacked `<dialog open>` / `[aria-modal="true"]` overlays.

## Verification & Measurements

- `./node_modules/.bin/biome check --write apps/web/src/transit/`: `Checked 10 files`, 0 issues.
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: 0 errors.
- `node tools/check/src/cli.ts`: **17/17 PASS**.
- Node Vitest (`src/transit/transit.test.ts`, `src/transit/relay-bridge.test.ts`, `src/transit/audio.test.ts`, `src/skeleton/bundle-diet.test.ts`): **21/21 PASS** (`sampleWebTransitTimetableInto = 0.138 us/call` vs `50 us` budget; `transit-boot-poll = 0.0487 ms`).
- Real Chromium `1440×900` (`--project chromium-isolated src/transit/transit.browser.test.ts`): **1/1 PASS** (`0 px` overlap inside `dialog.aw-transit-dialog`, `0` new floating pills, live `arcward:transit-relay-repaired` upgrade, Clean View `body.aw-clean`, stacked modal + IME + capture-phase `Escape`, ring swap to `sea-stacks-v1`, clean `stop()`).
- `./node_modules/.bin/vite build apps/web`: **PASS** (`1.32 s`).
