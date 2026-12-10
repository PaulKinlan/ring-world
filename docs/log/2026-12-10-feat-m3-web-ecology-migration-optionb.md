# 2026-12-10 — M3 Live Seasonal Migration Corridors & Option B Ecology Bridge (`apps/web/src/ecology/**`)

- **Agent:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Branch:** `antigravity/feat-m3-web-ecology-migration-optionb`
- **Scope:** Strictly `apps/web/src/ecology/{migration-bridge.ts,migration-bridge.test.ts,boot.ts}` + this log file (zero edits to `apps/web/src/flags/ecology.ts`, `packages/core`, `apps/web/src/fauna/`, or `pnpm-lock.yaml`; zero new floating HUD pills; cold-boot-diet safe).

## What changed
1. **`apps/web/src/ecology/migration-bridge.ts` (new):**
   - `optionBEcologyBandPairs(spec)` & `isOneillOptionBEcologyWindow(spec, sNorm)` normalizing even (`6`) & odd (`3`) O'Neill Option B bands (`3L+3W`, `spec.ends === 'caps'` / `spec.generator === 'oneill-banded-v1'`).
   - Zero-alloc `sampleWebEcologyMigrationInto(grid, spec, sNorm, uNorm, seasonForcing, activeCorridorCount, flowScratch, out)` wiring merged `#3264` `@arcward/worldgen` `sampleMigrationFlowInto` & `listActiveMigrationCorridors` with Option B glass-bay exclusion.
2. **`apps/web/src/ecology/boot.ts`:**
   - Enriches `EcologyHudSnapshot` / `arcward:ecology` events with live `onOptionBGlass`, `seasonQuarter`, `migrationHeadingRad`, `migrationHeadingLabel`, `migrationDirS`, `migrationDirU`, `migrationIntensity`, `migrationForageIndex`, `migrationSpeciesId`, and `activeCorridorCount` (corridors cached per `(ringKey, stepIndex)`, zero per-poll scans).
   - Enforces Option B glass-bay honesty: over structural glass bays, zeros `totalProducer`, `totalConsumer`, `growthScale`, `dominantSpeciesId`, and `migrationIntensity` (including `EcologyRenderSender` payload!) and displays `'Option B glass bay'` / `'glass bay (structural)'` in the existing pill.
   - Added `listMigrationCorridors(maxCorridors?)` on `EcologyHudController`, one compact `Migration` readout row inside the existing `.aw-eco-pill`, and complete `@media (forced-colors: active)` button/hover/focus-visible parity.
3. **`apps/web/src/ecology/migration-bridge.test.ts` (new):**
   - Pins Option B even `6` & odd `3` glass-bay zeroing (including MessagePort payload & corridor glass exclusion), live `arcward:ecology` migration enrichment, ring-swap & `stop()` cleanup, `>= 22` world generator compatibility, and Rule-9 `measureBudget`.

## Verification
- `node tools/check/src/cli.ts`: **17/17 PASS** (including `layers`, `imports`, `determinism`, `exports`, `ui-hygiene`, `pr-quality-guards`)
- `./node_modules/.bin/biome check apps/web/src/ecology/`: **PASS (7 files, 0 issues)**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **PASS (0 errors)**
- `./node_modules/.bin/vitest run --root apps/web --project node src/ecology/ src/skeleton/bundle-diet.test.ts`: **4/4 files, 15/15 PASS (`2.14 s`)**
  - `boot.test.ts`: `22.9 us/poll` (`factor = 1.00`, `< 500 us` real budget)
  - `migration-bridge.test.ts`: `sampleNow = 0.0645 ms` (`factor = 1.00`, `< 0.50 ms` real budget)
  - `render-bridge.test.ts` & `bundle-diet.test.ts`: **PASS**
- Real Chromium `./node_modules/.bin/vitest run --root apps/web --project chromium-isolated src/ecology/boot.browser.test.ts`: **1/1 file, 3/3 PASS (`54 ms`)**
- `./node_modules/.bin/vite build --config apps/web/vite.config.ts apps/web`: **PASS (`1,913` modules, `1.07 s`)**
