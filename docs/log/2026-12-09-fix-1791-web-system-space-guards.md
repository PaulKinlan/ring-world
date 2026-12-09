# 2026-12-09 — Fix #1791 (`apps/web/src/system-space/` dialog poll fight, pre-launch mode leak, ring-switch clear/port reset & non-finite guards)

**Tool / model:** `[antigravity gemini-4-neon]`
**Issue:** `#1791`
**Branch:** `antigravity/fix-1791-web-system-space-guards`

## What changed

1. **Modal `<dialog>` 10 Hz poll fight (`apps/web/src/system-space/boot.ts`):**
   - `emitUi(openDialogOverride?: boolean)` now omits `openDialog` on routine 100 ms `pollTimer`, `stepFlight`, and `sampleNow` ticks instead of always emitting `openDialog: dialogOpen`, preventing the 10 Hz poll from forcing the Universe Star Chart `<dialog>` back open after Escape/Close or slamming it shut after opening via the HUD pill button (`packages/ui/src/panels/universe-chart/panel.ts:552-553`).
   - `onReady` emits `openDialog: true` only when `Shift+U` pre-toggled the dialog before mount; `Shift+U` (`onKeyDown`) syncs against the live DOM `dialog.aw-uchart-dialog` open state when present so closing via Escape/Close re-opens on the first `Shift+U` press.
2. **Pre-launch mode restoration, departing `ringKey` clear & `activePort` reset (`apps/web/src/system-space/boot.ts`):**
   - Captures `preLaunchMode` (`'walk' | 'fly'`) on `launchFromRimPort()` and restores it via `app.sim.send({ type: 'setMode', ... })` on dock completion (`returnToRimPort`), fallback abort, mid-flight `stop()`, `onRingChange()` when `next.mode === undefined`, and `jumpToSystem()`'s `!app.updateRing` fallback.
   - Clears the *departing* `activeRingKey` before updating `activeSpec`/`activeRingKey` and resets `activePort = null`, `phaseElapsedS = 0`, and `stopLoop()` in both `onRingChange()` and `jumpToSystem()` fallback; guards missing `next.spec` and catches invalid `ringClass` throws from `ringSpecFromName()`.
3. **Non-finite pose/clock/spec/`pollMs` & storage sanitization (`apps/web/src/system-space/{boot.ts,store.ts}`):**
   - Sanitizes `opts.pollMs` (`Number.isFinite && >= 0`) so `NaN`/negative values cannot spin a 250 Hz `setInterval`.
   - Guards non-finite `nowMs()` in `startLoop()`, non-finite `pos`/`clockTimeS`/`circumferenceM`/`radiusM`/`plates.periodS`/`orbitPhase`/`tilt`/`spinMps` in `computeStarPosInto()`/`starOrbitDistanceForRing()`/`emitUi()`.
   - Rejects whitespace-only `id`/`name` and trims `starClass`/`ringClass` in `store.ts` `sanitizeEntry()`.
4. **Tests (`apps/web/src/system-space/boot.test.ts`):**
   - Added regression coverage for routine poll `openDialog: undefined`, DOM dialog `Shift+U` resync, pre-launch `'walk'` restoration across dock / ring change / `stop()`, departing `ringKey` clear order, non-finite pose/clock/`pollMs`, whitespace-only store entries, and invalid stored `ringClass` jump safety.

## Verification

- `node tools/check/src/cli.ts`: PASS
- `./node_modules/.bin/tsc --noEmit -p apps/web/tsconfig.json` & `tsconfig.node.json`: PASS
- `./node_modules/.bin/biome check`: PASS (`3` files, `0` issues)
- `./node_modules/.bin/vite build apps/web`: PASS (`717 ms`)
- Node Vitest `src/system-space/boot.test.ts` + `src/flags/system-space.test.ts`: PASS (`2/2` files, `8/8` tests, `sampleNow=1.64 us` vs `100 us` budget)
- Chromium Vitest `src/flags/system-space.browser.test.ts`: PASS
