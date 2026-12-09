# 2026-12-09 — Fix #1822 (`apps/web/src/chord-drive/` standalone mode restore, NaN timer/clock guards & SVG preview/ring-switch safety)

**Tool / model:** `[antigravity gemini-4-neon]`
**Issue:** `#1822`
**Branch:** `antigravity/fix-1822-web-chord-drive-guards`

## What changed

1. **Standalone pre-flight mode restoration (`apps/web/src/chord-drive/boot.ts`):**
   - Captures `preFlightMode` (`'walk' | 'fly'`) on `engage()` before switching sim to `'fly'`, and restores it on `finishFlight()` and mid-flight `stop()` even when `?flags=craft` (`craftBridgeSeen`) is inactive, while preserving `{ type: 'setMode', mode: 'walk' }` + `{ type: 'setCraftTier', tier: 'ship' }` when the Ship bridge is active.
2. **`pollMs` / `nowMs()` / `rafId` timer hardening (`apps/web/src/chord-drive/boot.ts`):**
   - Sanitizes `opts.pollMs` (`Number.isFinite && >= 0`) before clamping `Math.max(16, ...)`, preventing `pollMs: NaN` from spinning a 250 Hz `setInterval`.
   - Guards non-finite `nowMs()` in `computeStepDt()` (shared by `scheduleNextFrame()` and `pollTimer`), `stepFrame()` telemetry throttle, `finishFlight()` abort timestamp, and `sampleNow()` abort notice; resets `rafId = 0` at RAF entry so early exits never leave a stale `rafId`.
3. **Geometry & ring-switch guards (`apps/web/src/chord-drive/boot.ts`):**
   - Guards degenerate `spec.circumferenceM <= 0` and non-finite `spec.widthM`/`pos` in `sampleTargetGround()`.
   - Guards non-finite `launchPos.h`/`targetPos.h`/`apexAltM` and sample `tNorm`/`pos.h` in `buildChordPreviewPoints()` so SVG preview points are always finite in `[0, 1]`.
   - Defaults `currentSimMode` safely on `onRingChange()` and dispatches inactive HUD if `next.spec` is absent.
4. **Tests (`apps/web/src/chord-drive/chord-drive.test.ts`):**
   - Added regression test verifying standalone `'walk'` mode restoration on `abort()` and mid-flight `stop()`, `pollMs: NaN` + `nowMs: () => NaN` safety, and finite `buildChordPreviewPoints()` output on non-finite heights.

## Verification

- `node tools/check/src/cli.ts`: PASS
- `./node_modules/.bin/tsc --noEmit -p apps/web/tsconfig.json` & `tsconfig.node.json`: PASS
- `./node_modules/.bin/biome check`: PASS (`2` files, `0` issues)
- `./node_modules/.bin/vite build apps/web`: PASS (`1.01 s`)
- Node Vitest `src/chord-drive/chord-drive.test.ts` + `src/flags/chord-drive.test.ts`: PASS (`2/2` files, `7/7` tests, `sampleNow=0.00033 ms/call` vs `0.05 ms` budget)
- Chromium Vitest `src/flags/chord-drive.browser.test.ts`: PASS (`1/1` file, `2/2` tests, `1.54 s`)
