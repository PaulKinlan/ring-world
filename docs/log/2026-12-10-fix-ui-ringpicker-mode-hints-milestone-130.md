# Session log: 2026-12-10 — Milestone #130: Harden `ring-picker`, `mode`, and `controls-hint` UI panels

- **Agent:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Branch:** `antigravity/fix-ui-ringpicker-mode-hints-milestone-130`
- **Scope:** `packages/ui/src/panels/{ring-picker,mode,controls-hint}/**` (`12` code/test files + this log)

## What changed

1. **`packages/ui/src/panels/controls-hint/panel.ts` & `panel.test.ts`:**
   - Wrapped `phoneLayoutApplies(win)`, `win.addEventListener('resize', onLayout)`, and `win.removeEventListener('resize', onLayout)` in `try/catch` so detached or restricted windows cannot crash `mount()`/`destroy()` or leak ref-counted head styles.
2. **`packages/ui/src/panels/mode/{format,panel}.ts` & `{format,panel}.test.ts`:**
   - Normalized `-0 -> 0` in `clampFlySpeedLog10`; hardened `formatModeReadout` with `own()` (`Object.hasOwn` + `!Array.isArray`) and surrogate-pair-safe `sliceSafe` in `sanitizeModeSector`.
   - Added 5th Clean View CSS selector (`.aw-clean .aw-panel.aw-p-mode`, zero `!important`), added `.aw-clean` ancestor/selector parity to `isCleanViewActive()`, guarded `state.address` -> `sector` with `own()`, guarded nullish `changed`, and isolated `api.setMode`, `setFlySpeed`, `adjustDecade`, `debugHop`, `set`, `toast`, and `win.{add,remove}EventListener` in `try/catch`.
3. **`packages/ui/src/panels/ring-picker/{orrery,tour,panel}.ts` & `{orrery,tour,panel}.test.ts`:**
   - Fixed degenerate `widthM === 0` arch-hit false positive in `computeOrreryGeometry` (`widthM > 0` required to intersect the ring band), fixed `[0, 1)` precision drift in `wrapUnit(dayFraction)`, normalized `-0 -> 0` on `archPhiDeg` and `daylight`, and added `own()` + `Object.hasOwn` on `ring` dimensions and sparse `look` arrays.
   - Added `MAX_TOUR_PRESETS = 64`, `MAX_TOUR_SEARCH_CHARS = 4096`, `own()`/`!Array.isArray` preset filtering in `orderedTourPresets`, `Object.hasOwn(look, 1)` in `detectTourView`, precision-safe `[0, 1)` wrap in `activeTourTimeId`, and nullish/array `address` guard in `formatTourPath`.
   - Added 5th Clean View CSS selector (`.aw-clean .aw-panel.aw-p-ring-picker`, zero `!important`), IME composition guard (`isComposing || keyCode === 229`) on `tourBox` `Escape`, `own()` + `MAX_RING_PICKER_PRESETS = 64` filtering in `fillOptions()`, `safeFlags()` guard on navigation addresses, nullish `changed` guard in `render()`, and `try/catch` isolation across `go`, `goTour`, `api.setTimeOfDay`, `set`, `api.switchPreset`, `api.releaseGameInput`, and `api.random`.

## Verification

- `./node_modules/.bin/biome check packages/ui/src/panels/controls-hint/ packages/ui/src/panels/mode/ packages/ui/src/panels/ring-picker/`: **15 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/ui/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/vitest run --root packages/ui --project node`: **60/60 files, 274/274 PASS**
- `./node_modules/.bin/vitest run --root packages/ui --project chromium-isolated src/panels/controls-hint/panel.browser.test.ts src/panels/mode/panel.browser.test.ts src/panels/ring-picker/panel.browser.test.ts`: **3/3 files, 20/20 PASS (`1.31 s`)**
