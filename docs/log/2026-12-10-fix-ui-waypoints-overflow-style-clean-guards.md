# 2026-12-10 — Harden `ui/waypoints` overflow-safe projection, ref-counted head style, Clean View CSS & hook isolation

**Agent:** `m2-world` (`[antigravity gemini-4-neon]`)  
**Branch:** `antigravity/fix-ui-waypoints-overflow-style-clean-guards`

## What I did

Hardened `packages/ui/src/panels/waypoints/{project.ts,panel.ts}`:

1. **`project.ts`:**
   - Tightened `isFiniteRingPos` with `!Array.isArray(pos)` and `Object.hasOwn` checks on `ts0`, `s`, `u`, `h`.
   - Added `safeDeltaPosS` and `safeNormalisePos` (keeping exact 0-ULP `deltaPosS` / `normalisePos` fast-paths on canonical quantised rings while safely handling non-quantised `C` and extreme `ts0 = 1e305` without throwing `RangeError` or overflowing to `NaN`).
   - Guarded on-screen `sx`/`syPx` and off-screen `dx`/`dy`/`scale` finiteness in `projectRingPosInto` so huge projections near `1e307` keep finite viewport coordinates and arrow angles instead of producing `NaN`.
   - Pre-wrapped `floorMod(view.pos.ts0, tiles)` in long-range `estimateSurveyHitPos` arch projection so extreme `ts0` never loses precision or overflows.
2. **`panel.ts`:**
   - Exported `WAYPOINTS_STYLE_ID = 'aw-waypoints-style'`, `WAYPOINTS_CSS`, and `MAX_WAYPOINT_LABEL_LEN = 96`; replaced the per-mount inline `<style>` with a lazy ref-counted `doc.head` style (`acquireStyle` / `releaseStyle`).
   - Added all 5 Clean View CSS selectors (`html.aw-clean`, `body.aw-clean`, `body:has(.aw-ui.aw-clean)`, `.aw-ui.aw-clean`, `.aw-clean`) + `[hidden]` and `forced-color-adjust: auto` in `@media (forced-colors: active)` (zero `!important`).
   - Sanitized waypoint labels (C0/C1/DEL control-char stripping + length cap), guarded non-array `state.atlas?.waypoints` and nullish/array waypoint entries, isolated `api.readViewSnapshot`, `requestAnimationFrame`, and `cancelAnimationFrame` in `try/catch`, and made `destroy()` idempotent.
3. **Tests:** Extended `project.test.ts` and added pure-Node `panel.test.ts`.

## Checks

- `./node_modules/.bin/biome check packages/ui/src/panels/waypoints/` — `6` files, `0` issues
- `./node_modules/.bin/tsc -p packages/ui/tsconfig.json --noEmit` — `0` errors
- `node tools/check/src/cli.ts` — `17/17 PASS`
- `./node_modules/.bin/vitest run --root packages/ui --project node` — `58/58` files, `256/256 PASS` (`777 ms`)
- `./node_modules/.bin/vitest run --root packages/ui --project chromium-isolated src/panels/waypoints/panel.browser.test.ts src/panels/waypoints/layout-batch.browser.test.ts` — `2/2` files, `8/8 PASS` (`97 ms`)
