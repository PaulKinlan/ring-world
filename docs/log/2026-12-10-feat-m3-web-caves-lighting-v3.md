# 2026-12-10 — M3/M5 Underground Caves & Starwells Bridge v3 (`apps/web/src/caves-lighting/**`)

- **Agent:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Branch:** `antigravity/feat-m3-web-caves-lighting-v3`
- **Tracking:** `Refs #1421`, `Refs #1312`, `Refs #1710`, `Refs #2219`, `Refs #331` (board `#5265`)
- **Owned files touched:** `apps/web/src/caves-lighting/mineralogy.ts`, `apps/web/src/caves-lighting/hud.ts`, `apps/web/src/caves-lighting/boot.ts`, `apps/web/src/caves-lighting/boot.test.ts`, `apps/web/src/caves-lighting/caves-lighting.browser.test.ts`, `docs/log/2026-12-10-feat-m3-web-caves-lighting-v3.md` (zero edits to `apps/web/src/flags/`, `packages/core`, `packages/ui/`, `packages/worldgen/`, or `pnpm-lock.yaml`).

## What Changed

1. **`#3519` Option B `3L+3W` Multi-Tile `absS(pos)` Glass-Bay Exclusion (`apps/web/src/caves-lighting/mineralogy.ts`, `boot.ts`):**
   - Directly wraps `@arcward/worldgen`'s `#3519` exports (`optionBCaveWindowPairCount`, `isCavePosInOneillWindow`, `resolveCaveProfileForSpec`), normalizing even (`bands: 6`), odd (`bands: 3`), AND defaulted/omitted `bands` on `generator === 'oneill-banded-v1'` -> `3` pairs (`3L+3W`), while keeping Option A (`bands < 2`) and open Ringworlds at `0`.
   - Filters cave entrances/shafts over Option B glass bays in `refreshShafts`, enforces open-skylight glass-bay honesty (`enclosure = 0`, `skylightFactor = 1`, `flooded = false`) in `sampleNow`, and blocks placed cave point lights over glass bays in `placeLampAtPlayer`.
2. **26 Curated Cavern Mineralogy & Subterranean Lighting Profiles + Future `27+` Fallback (`apps/web/src/caves-lighting/mineralogy.ts`):**
   - Added `CAVE_MINERALOGY_PROFILES`, `CAVE_MINERALOGY_GENERATORS`, and `resolveCaveMineralogy(spec)` aligned 1:1 with `#3519` (including `mangrove-deltas-v1` `root-hall`, `obsidian-steppes-v1` `ember-tube`, `bioluminescent-fjords-v1` `sea-cave`, `redwood-calderas-v1` `root-hall`) plus deterministic fallback for future `27+` generators.
   - Feeds subtle biome-aware `headlampTintRgb` into `SuitHeadlampRenderState` (preserving `#3388` subterranean readability) and exposes additive `getMineralogy()` & `getHabitatInfo()` on `CavesLightingBootHandle`.
3. **Lazy In-Panel Mineralogy Strip, 4-Selector Clean View (`body.aw-clean`), Capture-Phase `Escape` (`NO_ACTIVE_DOC`) & Forced-Colors Parity (`apps/web/src/caves-lighting/hud.ts`, `boot.ts`):**
   - Lazily mounts compact `.aw-ch-v3-mineral` strictly inside existing `.aw-panel.aw-p-caves-hud` only when HUD is visible (`0` nodes when dormant, `0` new floating HUD pills, preserving `#3370` left-rail compaction) with ref-counted `<style id="aw-caves-v3-styles">` (`CAVES_V3_CSS`: zero `!important`, 4-selector Clean View hide, `@media (forced-colors: active)` `Canvas`/`CanvasText`/`Highlight` separation).
   - Added `body.aw-clean` to `isCavesCleanViewActive`, added IME (`isComposing`/`keyCode === 229`) + `NO_ACTIVE_DOC` editable guards to `shouldIgnoreCavesHotkey`, and added capture-phase `shouldCloseCavesHudOnEscape` to dismiss manual surface headlamp HUD cleanly while yielding to foreign `<dialog open>` / `[aria-modal="true"]`.

## Verification & Measurements

- `./node_modules/.bin/biome check apps/web/src/caves-lighting/`: `7` files, `0` issues.
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: `0` errors.
- `node tools/check/src/cli.ts`: **17/17 PASS**.
- Node Vitest (`boot.test.ts` 8/8 `0.0776 ms`, `hud.test.ts` 7/7 `0.0442 ms`, `bundle-diet.test.ts` 3/3): **3/3 files, 18/18 PASS**.
- Real Chromium `1440×900` (`--project chromium-isolated src/caves-lighting/caves-lighting.browser.test.ts`): **1/1 PASS** (`0 px` overlap inside `.aw-panel.aw-p-caves-hud`, `0` new floating pills, Option B glass-bay lamp refusal + Land Strip placement, Clean View `body.aw-clean`, foreign `<dialog open>` + capture-phase `Escape`, ring swap to `obsidian-steppes-v1` `ember-tube`, clean `stop()`).
- `./node_modules/.bin/vite build apps/web`: **PASS** (`2,088` modules, `2.32 s`).
