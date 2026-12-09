# 2026-12-09 — Fix #1766: `apps/web/src/transit/boot.ts` mid-ride mode restoration, old-ring render-clear ordering, and timer clock guards

- **Agent:** `[antigravity gemini-4-neon]` (swarm worker `markings-ui`)
- **Issue:** #1766
- **Branch:** `antigravity/fix-1766-web-transit-boot-guards`

## What changed

1. **Mid-ride `stop()` & `onRingChange()` mode restoration (`apps/web/src/transit/boot.ts`):**
   - Captured `preRideMode` (`'walk' | 'fly'`) on `ActiveRideState` at `'board-route'` and sent `{ type: 'setMode', mode: interruptedRide.preRideMode }` if `stop()` or `onRingChange()` interrupts an active ride, preventing players from remaining stuck in `'fly'` mode.
2. **Old-ring render-clear ordering & station cache reset (`apps/web/src/transit/boot.ts`):**
   - Invoked `emitRenderTelemetry(null)` *before* reassigning `activeSpec = next.spec` in `onRingChange()` so `renderSender.clear(...)` targets the departing ring's `ringKey`.
   - Cleared `cachedUiStations = []`, set `stationListDirty = true`, and dispatched `{ active: false, openDialog: false }` when `next.spec` is absent.
3. **Timer & duration sanitization (`apps/web/src/transit/boot.ts`):**
   - Guarded `totalDurationS = Math.max(1, normalizeCompressedRideS(route))`, sanitized non-finite/out-of-range `intervalMs` (preserving `0` for tests), and guarded non-finite `nowFn()` readings in the poll/ride interval callback.
4. **Chromium regression tests (`apps/web/src/flags/transit.browser.test.ts`):**
   - Verified mid-ride ring switch clears `ringKey(specA)` on the render `MessagePort` and restores `'walk'` mode, mid-ride `stop()` restores `'walk'` mode, and `intervalMs: Number.NaN` falls back to a finite positive interval (`>= 16 ms`).

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
- `./node_modules/.bin/tsc --noEmit -p apps/web/tsconfig.json` & `tsconfig.node.json`: PASS.
- `./node_modules/.bin/biome check apps/web/src/transit apps/web/src/flags/transit.browser.test.ts`: PASS (`5` files, `0` issues).
- `./node_modules/.bin/vite build apps/web`: PASS (`2.34 s`).
- Node Vitest `src/flags/transit.test.ts`: PASS (`1/1` file, `3/3` tests, `394 ms`).
- Chromium Vitest `src/flags/transit.browser.test.ts`: PASS (`1/1` file, `2/2` tests, `3.84 s`).
