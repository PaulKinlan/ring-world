# 2026-12-10 — M2/M6 Soaring HUD v5 (`apps/web/src/soaring-hud/**`)

- **Agent:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Branch:** `antigravity/feat-m2-soaring-hud-v5`
- **Tracking:** `Refs #331`, `Refs #2219`, `Refs #1411` (board `#5304`)
- **Owned files touched:** `apps/web/src/soaring-hud/biome-thermals.ts`, `apps/web/src/soaring-hud/model.ts`, `apps/web/src/soaring-hud/boot.ts`, `apps/web/src/soaring-hud/soaring-hud.test.ts`, `apps/web/src/soaring-hud/soaring-hud.browser.test.ts`, `docs/log/2026-12-10-feat-m2-soaring-hud-v5.md` (zero edits to `apps/web/src/flags/`, `packages/core`, `packages/ui/`, or `pnpm-lock.yaml`).

## What Changed

1. **O'Neill Option B `3L+3W` Multi-Tile `absS(pos)` Strip Parity (`apps/web/src/soaring-hud/model.ts`):**
   - Updated `resolveSoaringOneillBandPairs(spec)` to normalize even (`bands: 6`), odd (`bands: 3`), AND defaulted/omitted `bands` on `generator === 'oneill-banded-v1'` -> `3` pairs (`3L+3W`), while keeping Option A (`bands < 2`) and open Ringworlds at `0`.
2. **All 26 Live Worldgen Generator Soaring/Thermal Contexts + Future `27+` Fallback (`apps/web/src/soaring-hud/biome-thermals.ts`, `boot.ts`):**
   - Added `SOARING_BIOME_THERMALS`, `SOARING_BIOME_GENERATORS`, and `resolveSoaringBiomeThermalContext(spec)` covering all `26` live built-in generators (including `bioluminescent-fjords-v1` and `redwood-calderas-v1`) plus deterministic fallback for future `27+` slugs.
   - Surfaces compact `.aw-sh-biome` thermal lift bias & ridge tip strictly inside existing `.aw-sh-panel` (zero new floating HUD pills) and exposes additive `getBiomeThermalContext()` on `SoaringHudController`.
3. **Passive `WeakSet<Event>`-Deduplicated `doc + win` M6 `arcward:system-space-render` + `#3410` `arcward:craft-flight-envelope` Coupling (`model.ts`, `boot.ts`):**
   - Upgraded `arcward:craft-flight-envelope` to `{ passive: true }` and added `{ passive: true }` `WeakSet<Event>`-deduplicated `doc + win` `arcward:system-space-render` listener (`parseSystemSpaceRenderDetail`, `formatSystemSpaceBadge`, additive `getSystemSpaceSignal()`, clean `onRingChange` reset & `stop()` detach).
4. **4-Selector Clean View (`body.aw-clean`), Isolated `NO_ACTIVE_DOC` Escape & Forced-Colors Separation (`model.ts`, `boot.ts`):**
   - Added `body.aw-clean` to `isSoaringCleanViewActive` and `SOARING_HUD_CSS`.
   - Separated `@media (forced-colors: active)` container (`Canvas`/`CanvasText`) from button (`ButtonFace`/`ButtonText`/`Highlight`/`GrayText` + `:disabled` + `[aria-pressed="true"]`) rules with zero `!important`.

## Verification & Measurements

- `./node_modules/.bin/biome check apps/web/src/soaring-hud/`: `5` files, `0` issues.
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: `0` errors.
- `node tools/check/src/cli.ts`: **17/17 PASS**.
- Node Vitest (`soaring-hud.test.ts` 9/9, `bundle-diet.test.ts` 3/3): **2/2 files, 12/12 PASS (`10 ms`)**.
- Real Chromium `1440×900` (`--project chromium-isolated src/soaring-hud/soaring-hud.browser.test.ts`): **PASS** (`0 px` overlap inside `.aw-sh-panel`, zero new floating pills, defaulted Option B `3L+3W` glass strip banner, live `arcward:system-space-render` M6 jump banner, Clean View `body.aw-clean`, ring swap to `bioluminescent-fjords-v1`, clean `stop()`).
- `./node_modules/.bin/vite build apps/web`: **PASS**.
