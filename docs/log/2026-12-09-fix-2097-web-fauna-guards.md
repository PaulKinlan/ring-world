# 2026-12-09 — Fix #2097: Web Fauna Departing-Key Clear, Hotkey, Interval, Guide & Bridge Guards

- **Agent / Model:** `antigravity gemini-4-neon` (swarm worker `testkit-fix`)
- **Issue:** #2097
- **Branch:** `antigravity/fix-2097-web-fauna-guards`

## Summary of Changes

Strictly scoped to `apps/web/src/fauna/{boot.ts,guide.ts,render-bridge.ts,boot.test.ts}`:

1. **`apps/web/src/fauna/boot.ts`**
   - Fixed departing `ringKey` clear order in `initRing()`: captures `prevRingKey = currentRingKey` and calls `sender?.clear(prevRingKey)` before updating `currentRingKey = nextKey` (instead of clearing the incoming ring's key).
   - Sanitized `opts.intervalMs` via `sanitizeIntervalMs()` (preserving `0` for test-disabled polling with default `dtS`, defaulting to `FAUNA_DEFAULT_INTERVAL_MS` on `NaN`/`Infinity`/negative, clamping positive finite intervals into `[16, 60_000]`).
   - Guarded `initRing()` / `stepNow()` against non-finite `spawnLook`, degenerate `spec.circumferenceM <= 0`, throwing `sharedMainRingContext()` / `ringKey()` / `setRing()`, and throwing/non-finite `nowMs()`; isolated throwing `win.dispatchEvent()` in `emitCue()`; guarded `triggerScatter()` against non-finite/non-positive `radiusM`; isolated every teardown step in `stop()`.
2. **`apps/web/src/fauna/guide.ts`**
   - Fixed `shouldIgnoreFaunaGuideHotkey()` evaluating `doc.querySelector?.('.aw-ui.aw-clean') !== null` to `true` (`undefined !== null`) on stub `Document` objects lacking `querySelector`, guarded nullish `e`/`doc`, and added `.aw-ui[hidden]` suppression.
   - Replaced squared-distance sums in `sync()` and `trackNearestSpecies()` with overflow-safe `Math.hypot()` guarded by finite positive `circumferenceM`; isolated `doc.dispatchEvent()`, `opts.onQuietObserveChanged?.()`, and `removeEventListener()` in `stop()`.
3. **`apps/web/src/fauna/render-bridge.ts`**
   - Added `if (activePort === port) return;` in `bindPort()` to prevent duplicate `'message'` listeners when re-binding the same port.
   - Sanitized `maxCapacity` and bounded `pack()` `n` against source TypedArray lengths in `createFaunaBatchPacker()`; guarded `ringKey()` throws in `onRing()` / `onPasses()`.
4. **Tests**
   - Expanded `apps/web/src/fauna/boot.test.ts` covering stub-doc hotkeys, `.aw-ui[hidden]`, packer bounds, departing-key clear order, `NaN` `intervalMs` + throwing `nowMs`/teardown isolation, and duplicate `bindPort()`.

## Verification

- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/web exec tsc --noEmit`: PASS (and `tsc -p tsconfig.node.json --noEmit`: PASS)
- `pnpm exec biome check apps/web/src/fauna`: PASS (`5` files, `0` issues)
- `pnpm --filter @arcward/web exec vitest run --project node src/fauna/boot.test.ts src/fauna/guide.test.ts`: **2/2 files, 7/7 tests PASS** (`2.57 s`; `web-fauna-guide steady sync=0.0241 ms` vs `0.10 ms` budget, `web-fauna-flag stepNow=0.3503 ms` vs `0.50 ms` budget)
