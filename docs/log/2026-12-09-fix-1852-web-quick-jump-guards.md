# 2026-12-09 — Fix #1852 (`apps/web/src/quick-jump/` NaN cylinder-hit/ray/distance guards, ring-switch cancel & .aw-clean hotkey guards)

**Tool / model:** `[antigravity gemini-4-neon]`
**Issue:** `#1852`
**Branch:** `antigravity/fix-1852-web-quick-jump-guards`

## What changed

1. **Pure target & formatting math (`apps/web/src/quick-jump/target.ts`):**
   - `intersectArchCylinder()`: validates finite positive `R`/`W`/`C`, finite `pos.{ts0,s,u,h}`, finite `minDistM >= 0`, finite `uM` (preventing `Math.abs(NaN) > halfW === false` from returning a `NaN` hit), and adds modular `sNorm0` fallback for extreme `pos.ts0` float64 overflow.
   - `pointerRayDir()`: sanitizes non-finite `yaw`/`pitch`/`fovRad`/`ndcX`/`ndcY`/`aspect` so it always returns a finite unit vector.
   - `formatJumpDistance()` & `maxGroundJumpRangeM()`: guards non-finite `distanceM` (`'0 m'` instead of `'NaN million km'`) and non-finite `spec.radiusM`.
2. **Controller lifecycle & hotkey/option guards (`apps/web/src/quick-jump/boot.ts`):**
   - Subscribes to `app.onRingChange` (unsubscribed on dispose) so switching rings cancels active targeting (`setActive(false)`) and clears `cachedSpec`/`cachedCtx`/`lastSimView`/`lastTarget`.
   - Guards `onKeyDown` against `ev.defaultPrevented`, editable `document.activeElement`, and `.aw-clean` screenshot mode.
   - Catches degenerate `ringContext(spec)` throws in `getContext()`, and sanitizes non-finite `fovRad`, `hoverThrottleMs`, `fadeMs`, and `clampBadgePosition()` arguments.
3. **Tests (`apps/web/src/quick-jump/{target.test.ts,boot.browser.test.ts}`):**
   - Added Node unit tests for `NaN`/`Infinity` inputs across `pointerRayDir`, `intersectArchCylinder`, `formatJumpDistance`, `maxGroundJumpRangeM`, and `clampBadgePosition`, plus extreme `ts0 = 1e308`.
   - Added Chromium browser test verifying `onRingChange` cancels active targeting & unsubscribes on dispose, and `.aw-clean` / `defaultPrevented` ignore `KeyT` activation with `NaN` options.

## Verification

- `node tools/check/src/cli.ts`: PASS
- `./node_modules/.bin/tsc --noEmit -p apps/web/tsconfig.json` & `tsconfig.node.json`: PASS
- `./node_modules/.bin/biome check`: PASS (`4` files, `0` issues)
- `./node_modules/.bin/vite build apps/web`: PASS
- Node Vitest `src/quick-jump/target.test.ts`: PASS (`1/1` file, `5/5` tests, `958 ms`)
- Chromium Vitest `src/quick-jump/boot.browser.test.ts`: PASS
