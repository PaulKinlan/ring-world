# Session Log — 2026-12-10 — M5 Survival Loop v2 (`apps/web/src/survival/**`)

- **Agent:** `[antigravity gemini-4-neon]` (`markings-ui`)
- **Branch:** `antigravity/feat-survival-loop-v2`
- **Scope (`7` files, strictly inside `apps/web/src/survival/**` + log):**
  - `apps/web/src/survival/progression.ts`
  - `apps/web/src/survival/boot.ts`
  - `apps/web/src/survival/field-hud.ts`
  - `apps/web/src/survival/progression.test.ts`
  - `apps/web/src/survival/boot.test.ts`
  - `apps/web/src/survival/survival-loop.browser.test.ts`
  - `docs/log/2026-12-10-feat-survival-loop-v2.md`

## What Changed

1. **Live M3/M5/M6 Passive Event Coupling (`progression.ts`, `boot.ts`):**
   - Added `{ passive: true }` `WeakSet<Event>`-deduplicated `doc -> win` listeners with full `onRingChange` reset and full 6-listener teardown in `stop()`:
     - `arcward:building-enclosure` (`parseSurvivalBuildingEnclosure`): modular Hearth Shelter / Modular Shelter coupling adds `+Math.round(hearthWarmth * 12)` °C ambient warmth, damps wind by up to 75%, sets `sheltered = true` (immediately updating `survival.sheltered` when entering/leaving), and upgrades `rest-warm` to `+45` warmth / `+15` health inside a warm Hearth Shelter.
     - `arcward:ecology` (`parseSurvivalEcologyEvent`): aligned 1:1 with live `EcologyHudSnapshot` (`seasonKind: 'orbital' | 'squares' | 'artificial' | 'none'`, `seasonQuarter: 'spring-bloom' | 'summer-peak' | 'autumn-drift' | 'winter-refuge'`, `seasonPhaseDeg` fallback, `tempDeltaC`, `wetnessScale`), applying seasonal thermal & precipitation-cooling forcing.
     - `arcward:craft-flight-envelope` (`parseSurvivalCraftEnvelope`): aligned 1:1 with all 5 live `#3410` regimes (`'stratosphere-blend'`, `'exosphere-rcs'`, `'orbital-handoff'`, `'oneill-axial-lowg'` -> pressurized cabin shield with `windMps = 0` and `precipCooling = 0`; `'surface-aero'` -> normal ambient).
   - Hardened `shouldIgnoreSurvivalHotkey` for `body.aw-clean` and IME `keyCode === 229`.
2. **24+ Generator & O'Neill Option B Default Parity (`progression.ts`):**
   - Added explicit biome/climate/harvest profiles for all 4 newest built-in generators (`sea-stacks-v1`, `limestone-cenotes-v1`, `mangrove-deltas-v1`, `obsidian-steppes-v1`) -> `24` explicit profiles + graceful future-slug fallback (`bioluminescent-fjords-v1`, etc.).
   - Updated `resolveSurvivalOptionBStripCount` to normalize even `6`, odd `3`, and defaulted `generator: 'oneill-banded-v1'` (with omitted `bands`) -> `6` strips (`3L+3W`).
3. **Field HUD Clean View, `#3053`/`#3088` Yield & Forced-Colors Parity (`field-hud.ts`):**
   - Added compact in-dialog `.aw-sf-badge[data-sf-badge="live-env"]` (`hidden` when idle — zero new floating pills) showing active `Cabin Shield · <regime>` and `<seasonLabel> ±N°C`, and upgraded `campBadge` for `Hearth Shelter` / `Modular Shelter`.
   - Upgraded `SURVIVAL_FIELD_HUD_CSS` with 4-selector Clean View hide for `dialog.aw-sf-dialog`, all 6 unnested `:where(body:has(...))` `#3053`/`#3088` progressive `max-height` tiers + `overscroll-behavior: contain`, and complete `@media (forced-colors: active)` coverage (explicit `CanvasText` text rules + `.aw-sf-trigger:disabled`, zero `!important`).

## Verification

- `biome check apps/web/src/survival`: **8 files, 0 issues**
- `tsc -p apps/web/tsconfig.json --noEmit` & `tsc -p apps/web/tsconfig.node.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- Node Vitest (`progression.test.ts`, `boot.test.ts`, `audio.test.ts`, `bundle-diet.test.ts`): **4/4 files, 17/17 PASS** (`sampleNow = 11.78 us/poll`, budget `< 400 us/poll`)
- Real Chromium `1440×900` (`--project chromium-isolated src/survival/survival-loop.browser.test.ts`): **1/1 PASS (`29 ms`, WCAG 2.2 AA `>= 4.5:1`, `0 px` HUD overlap, Clean View & forced-colors verified)**
- `vite build apps/web`: **PASS (`2,036` modules, `3.54 s`)**
