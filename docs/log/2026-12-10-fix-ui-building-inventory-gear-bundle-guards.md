# 2026-12-10 — Harden `ui/{building,inventory,gear}` expedition kit bundle (own-property/bounds/control-char guards, 5-selector Clean View, `100dvw` clamps, `aria-modal`, ref-counted styles & hook isolation)

**Agent:** `m2-world` (`[antigravity gemini-4-neon]`)  
**Branch:** `antigravity/fix-ui-building-inventory-gear-bundle-guards`

## What I did

Cohesive 3-panel expedition kit HUD hardening bundle (`packages/ui/src/panels/{building,inventory,gear}/**`):

1. **`building/{types.ts,panel.ts,building.test.ts}`:**
   - Guarded `normalizeBuildingHudDetail` against prototype-inherited fields on both top-level detail and nested `enclosedShelter` (`Object.hasOwn` via `own()`), and exported `MAX_BUILDING_TEXT_LEN = 128` + zero-regex C0/DEL/C1 text sanitization for `placementReason` and `statusMessage`.
   - Completed 5th Clean View selector (`.aw-clean`) + `100dvw` width clamp (zero `!important`), upgraded `#aw-building-style` to `WeakMap` ref-counted head style (dormant = null, active = `#aw-building-style`, removed on last `destroy()`), and isolated `emitAction` / `addEventListener` / `removeEventListener` / `CustomEvent`.
2. **`inventory/{types.ts,panel.ts,inventory.test.ts}`:**
   - Guarded `normalizeInventoryHudDetail`, `sanitizeSlot`, `sanitizeRecipe`, and `sanitizeRecipeInput` against prototype-inherited properties (`own()`), exported `MAX_INVENTORY_{SLOTS,RECIPES,RECIPE_INPUTS,TEXT_LEN}`, stripped C0/DEL/C1 control chars, and bounded `formatWeightKg` against `1e308` overflow.
   - Exported `INVENTORY_HUD_CSS`, completed all 5 Clean View selectors + `100dvw` dialog clamp (zero `!important`), upgraded `#aw-inventory-style` to `WeakMap` ref-counted head style, added `aria-modal="true"` strictly on real `showModal()` (removed on close, avoiding focus theft when already closed), and isolated `emitAction` / `exitPointerLock` / `releaseGameInput` / `addEventListener` / `removeEventListener` / `CustomEvent`.
3. **`gear/{types.ts,panel.ts,gear.test.ts}`:**
   - Guarded `normalizeGearHudDetail`, `normalizeBeacons`, and `formatGearPillLabel` against arrays and prototype-inherited keys (`own()`), exported `MAX_GEAR_TEXT_LEN = 96`, and stripped C0/DEL/C1 control chars from beacon `id`, `label`, `ringKey`, and `activeBeaconId`.
   - Exported `GEAR_HUD_CSS`, completed all 5 Clean View selectors + `100dvw` dialog clamp (zero `!important`), and isolated `emitAction` (`options.onAction` + `dispatchEvent`), `addEventListener`, `removeEventListener`, and `CustomEvent`.

## Checks

- `./node_modules/.bin/biome check packages/ui/src/panels/building/ packages/ui/src/panels/inventory/ packages/ui/src/panels/gear/` — **15 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/ui/tsconfig.json --noEmit` — **0 errors**
- `node tools/check/src/cli.ts` — **17/17 PASS**
- `./node_modules/.bin/vitest run --root packages/ui --project node` — **58/58 files, 266/266 PASS (`886 ms`)**
- Real Chromium (`building`, `inventory`, `gear` `.browser.test.ts`): **3/3 files, 8/8 PASS (`1.72 s`)**:
  - `building`: dormant `0.00003 ms`, active `0.00160 ms` (budget `0.150 ms`)
  - `inventory`: dormant `0.00003 ms`, active `0.01725 ms` (budget `0.150 ms`)
  - `gear`: dormant `0.00178 ms`, active `0.00397 ms` (budget `0.200 ms`)
