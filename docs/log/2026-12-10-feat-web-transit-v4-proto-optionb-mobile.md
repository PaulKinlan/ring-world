# Log: Web Transit v4 — Prototype-Key Safety, `NaN` Bands / Huge-`ts0` Option B Guard & Mobile Clamp

- **Date:** 2026-12-10
- **Author:** antigravity previous model (`testkit-fix`)
- **Branch:** `antigravity/feat-web-transit-v4-proto-optionb-mobile`
- **Scope (`owns`):** `apps/web/src/transit/{flavor.ts,relay-bridge.ts,boot.ts,relay-bridge.test.ts,transit.browser.test.ts}`

## What Changed
1. **Prototype-key safety & case-insensitive `26/26` generator flavor lookup (`apps/web/src/transit/flavor.ts`):**
   - Exported `Object.hasOwn`-safe `hasCuratedTransitGenerator(id)` and replaced bare `TRANSIT_GENERATOR_FLAVORS[raw]` indexing in `resolveWebTransitGeneratorFlavor` (preventing `'toString'` / `'constructor'` / `'__proto__'` from returning `Object.prototype` functions and crashing downstream callers), with trimmed lowercase matching and refreshed `26` live generator comments.
2. **`NaN` `bands`, case-insensitive `oneill-banded-v1` & huge-`ts0` overflow safety (`apps/web/src/transit/relay-bridge.ts`):**
   - Updated `resolveWebTransitOptionBBandPairs` so non-finite (`NaN`) or omitted `bands` on `ends === 'caps'` + trimmed lowercase `oneill-banded-v1` default cleanly to `3` pairs (`3L+3W`), while explicit finite `bands < 2` (Option A) and open rings return `0`.
   - Added overflow-safe `wrapTransitAbsS(pos, C)` (wrapping `pos.ts0` modulo `C / TILE_BASE_M` when `absS(pos)` overflows on extreme `ts0`) and routed `isWebTransitPosOnOptionBWindow`, `snapTransitArrivalToSafeLandStrip`, and `sampleWebTransitCorridorContextInto` through it.
3. **Mobile `390×844` clamp, 5-selector Clean View & `max-height` yields (`apps/web/src/transit/boot.ts`):**
   - Added `box-sizing: border-box` to `.aw-tr-v3-strip` and `.aw-tr-v3-badge`, extended Clean View CSS to all 5 selectors across both `.aw-tr-v3-strip` and `dialog.aw-transit-dialog` (zero `!important`), added post-base `@media (max-width: 600px)` dialog/strip/badge clamp (`width/max-width: calc(100vw - 24px); padding: 12px;`, wrapping badges), and added `:where(body:has(...)) dialog.aw-transit-dialog` `max-height` yields for `.aw-live-presence`, `.aw-p-tool-dock`, `.aw-toast.aw-show`, and `.aw-p-audio-captions`.
4. **Tests (`relay-bridge.test.ts`, `transit.browser.test.ts`):**
   - Pinned `hasCuratedTransitGenerator` prototype safety, case-insensitive lookup, `NaN` `bands`, explicit Option A `bands: 1`, extreme `ts0 = 1e305` glass-bay detection + Land-Strip snap, and CSS invariants in Node unit tests.
   - Added real Chromium `390×844` mobile layout checks confirming `dialog.aw-transit-dialog` and `.aw-tr-v3-strip` stay strictly on-screen (`0 px` overflow) alongside `.aw-p-tool-dock` and `.aw-toast.aw-show`, plus `body.aw-clean` hiding both dialog and strip.

## Verification
- `./node_modules/.bin/biome check apps/web/src/transit/`: **PASS**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `@arcward/web` Node Vitest (`src/transit/` + `src/skeleton/bundle-diet.test.ts`): **PASS**
- `@arcward/web` real Chromium (`--project chromium-isolated src/transit/transit.browser.test.ts`): **PASS**
- `pnpm --filter @arcward/web build`: **PASS**
