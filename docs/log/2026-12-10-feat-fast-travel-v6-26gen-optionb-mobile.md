# 2026-12-10 — Fast Travel v6 (`26/26` live generators with `Object.hasOwn` safety, defaulted Option B `3L+3W` warp guard, Live-Presence yields & `390x844` mobile clamp)

- **Agent:** `[antigravity gemini-4-neon]` (`markings-ui`, PR `#93`)
- **Branch:** `antigravity/feat-fast-travel-v6-26gen-optionb-mobile`
- **Scope (`5` files):**
  - `apps/web/src/fast-travel/model.ts`
  - `apps/web/src/fast-travel/boot.ts`
  - `apps/web/src/fast-travel/fast-travel.test.ts`
  - `apps/web/src/fast-travel/fast-travel.browser.test.ts`
  - `docs/log/2026-12-10-feat-fast-travel-v6-26gen-optionb-mobile.md`

## What changed

1. **`26/26` live world generator catalog, curated landmarks & prototype-pollution fix (`model.ts`):**
   - Added `bioluminescent-fjords-v1` (`oceans-ice`) and `redwood-calderas-v1` (`lush-wetlands`) to `FAST_TRAVEL_GENERATOR_CATALOG` and added 3 curated destinations each in `GENERATOR_CURATED_SPOTS` (`26/26` live generators pinned via `listWorldGenerators()`).
   - Exported case-insensitive `hasCuratedFastTravelGenerator(id)` and normalized `getFastTravelGeneratorMeta(id)` lookups to lowercase.
   - Replaced bare bracket indexing in `buildCuratedSpotsForGenerator` with `Object.hasOwn(GENERATOR_CURATED_SPOTS, normalizedGenId)`, preventing prototype-key crashes (`toString`, `constructor`, `__proto__`, `valueOf`) while keeping clean `27+` fallback.
2. **Defaulted Option B `3L+3W` warp guard & Land Strip shortcuts (`model.ts`):**
   - Updated `resolveOneillBandPairs` (and widened `Pick<RingSpec, 'ends' | 'bands' | 'generator'>` across `isWindowStripAt`, `snapToSafeLandStripS`, `resolveOptionBStripCount`, `guardOneillWarpTarget`) so omitted or non-finite `bands` on `ends === 'caps'` + case-insensitive `oneill-banded-v1` resolves to `3` pairs (`6` strips, `3L+3W`) while preserving explicit Option A (`bands <= 1 -> 0`) and open rings (`0`).
   - Automatically enables glass-bay warp nudging, Land Strip 1..3 shortcuts, Axis Vista nadir anchoring, and curated spot snapping on defaulted Option B cylinders.
3. **Clean View dialog hide, Live-Presence/MCPC dialog height yields & `390x844` mobile clamp (`boot.ts`):**
   - Extended Clean View CSS to hide both `.aw-ft-host` and open `dialog.aw-ft-dialog` across all 4 selectors (`html.aw-clean`, `body.aw-clean`, `.aw-clean`, `body:has(.aw-ui.aw-clean)`).
   - Added `.aw-live-presence:not([hidden])` and `.aw-mcpc-trigger:not([hidden])` single & stacked dialog `max-height` yields alongside `.aw-oneill-pill` and `.aw-first-light`.
   - Added `box-sizing: border-box` on `.aw-ft-pill`, `.aw-ft-dialog`, `.aw-ft-surface`, and `.aw-ft-input`, plus post-base `@media (max-width: 600px)` clamp (`calc(100vw - 20px)` width without overriding `max-height` yields, single-column grid, wrapping form, `>= 32px` tap targets; zero `!important`).

## Verification

- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/biome check apps/web/src/fast-travel`: **4 files, 0 issues**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `@arcward/web` Node Vitest (`src/fast-travel/fast-travel.test.ts` 13/13 + `src/skeleton/bundle-diet.test.ts` 3/3): **2/2 files, 16/16 PASS (`1.17 s`)**
- `@arcward/web` real Chromium Vitest (`--project chromium-isolated src/fast-travel/fast-travel.browser.test.ts`): **1/1 file, 3/3 PASS (`44 ms`, defaulted Option B 3 Land Strip shortcuts, `1440x900` `0 px` overlap vs Share/`? Help`/`⚙ Options`/Live-Presence/MCPC, `390x844` mobile `0 px` overflow on host pill & open dialog, `body.aw-clean` hiding both host & open dialog)**
- `./node_modules/.bin/vite build apps/web`: **PASS (`2,164` modules, `1.20 s`)**
