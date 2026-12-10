# 2026-12-10 — M5 Excavation, 24-Generator Strata & O'Neill Option B Glass-Bay Protection v3

- **Tool / Model:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Branch:** `antigravity/feat-m5-web-digging-v3`
- **Issue Refs:** `Refs #1329`, `Refs #331`, `Refs #2219`

## What changed

Strictly inside `apps/web/src/digging/**` (zero edits to `apps/web/src/flags/`, `packages/core`, `packages/sim/`, or `pnpm-lock.yaml`; preserves 100% of live `DigSalvageYieldDetail` shape on `arcward:dig-salvage-yield` — `{ ringKey, stratum, depthBelowSurfaceM, excavatedVolumeM3, soil, basalt, calcite, builderAlloy, pos }`):

1. **O'Neill Option B `3L+3W` Multi-Tile `absS(pos)` Glass-Window Hull Protection (`excavation-bridge.ts`, `boot.ts`):**
   - Upgraded `resolveWebDigOptionBBandPairs()` to normalize even (`bands: 6`), odd (`bands: 3`), AND defaulted/omitted `bands` on `generator === 'oneill-banded-v1'` identically to `3` pairs (`3L+3W`).
   - Upgraded `isWebDigPosOnOptionBWindow()` to use `@arcward/core`'s multi-tile `absS(pos)` + `floorMod`.
   - Upgraded refusal announcement in `digAtView` and `applyOp` to `"Hull Glass Protected — Cannot Excavate Window Bay (O'Neill Option B glass window strip)."`.
2. **24/24 Generator-Honest Strata & Yield Flavors (`excavation-bridge.ts`, `boot.ts`):**
   - Added `DIG_STRATA_GENERATORS` and `resolveWebDigStrataProfile()` covering all **24** live `@arcward/worldgen` generators (including `sea-stacks-v1`, `limestone-cenotes-v1`, `mangrove-deltas-v1`, `obsidian-steppes-v1`, `oneill-banded-v1`, plus graceful future-slug fallback), tuning `soilDepthM`, `midStratum`, `deepBasaltDepthM`, `alloyDepthM`, `flavorLabel`, and per-material `yieldScale`.
   - Surfaced live strata flavor + Option B `3L+3W` glass-guard badge (`[data-dig-strata="true"]`) inside existing `.aw-digging-hud`.
3. **Clean View, Capture-Phase Escape & Forced-Colors Parity (`boot.ts`, `digging.browser.test.ts`):**
   - Replaced raw inline HUD styles with ref-counted `<style id="aw-digging-hud-styles">` (`DIGGING_HUD_CSS`, zero `!important`), including `html.aw-clean` / `body.aw-clean` / `body:has(.aw-ui.aw-clean)` hide rules, `@media (prefers-reduced-motion: reduce)`, and full `@media (forced-colors: active)` button/container/disabled/pressed/hover separation (`ButtonFace`/`ButtonText`/`Highlight`/`HighlightText`/`GrayText`).
   - Added `ev.stopPropagation()` to capture-phase `Escape` handler and added real Chromium `1440×900` browser test `digging.browser.test.ts` (`0 px` overlap verified).

## Verification

- `./node_modules/.bin/biome check apps/web/src/digging/`: 8 files, 0 issues
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: 0 errors
- `node tools/check/src/cli.ts`: 17/17 PASS
- `./node_modules/.bin/vitest run --root apps/web src/digging/boot.test.ts src/digging/excavation-bridge.test.ts src/digging/render-bridge.test.ts src/skeleton/bundle-diet.test.ts`: 4/4 files, 16/16 PASS (`evaluateWebDigSalvageYield = 0.201 us/call < 50 us`, `digAtView + fillPaddedChunk = 0.236 ms`)
- `./node_modules/.bin/vitest run --root apps/web --project chromium-isolated src/digging/digging.browser.test.ts`: 1/1 file PASS (real Chromium `1440×900`, `0 px` overlap)
- `./node_modules/.bin/vite build apps/web`: clean production build
