# Fix Flaky `timed out waiting for the view to turn` in `skeleton.browser.test.ts` (`#2311`)

**Agent:** `[antigravity hydrogen-l-tf-high]` (`ui-craft`)  
**Closes:** `#2311`  
**Branch:** `antigravity/fix-2311-skeleton-browser-test-turn-flake`  
**Date:** 2026-12-09  

## Root Cause Analysis
Issue `#2311` (`runs/48292999995`, prior to `#2293` `723b53aa`) failed on `'timed out waiting for the view to turn'` because `skeleton.browser.test.ts` previously fired a single synchronous burst immediately after `document.pointerLockElement === p.canvas`, which dropped events if `pointerlockchange` had not yet flipped `locked = true` in `packages/input/src/capture.ts`. While `#2293` converted that burst into a `5 ms` poll loop, inspection of `apps/web/src/skeleton/skeleton.browser.test.ts` and `packages/input/src/capture.ts` showed four remaining flake/race hazards:

1. **Async `pointerlockchange` readiness gap:** waiting only for `document.pointerLockElement === p.canvas` could capture `unturned` / begin dispatching before `capture.ts`'s `pointerlockchange` handler set `locked = true` (`isLooking() === true`).
2. **Unhandled `requestPointerLock()` rejection & one-shot deadlock:** calling `p.canvas.requestPointerLock?.()` from a timer poll without `.catch(() => {})` rejects with `NotAllowedError` in Chromium when lacking a user gesture, and `reRequestedLock` never retried after transient pointer-lock drops.
3. **`copy-snapshots` worker transfer flood (`800` `postMessage`/sec):** dispatching `4` `PointerEvent`s inside a `5 ms` `until()` poll called `SnapshotWriter.publish()` `800` times/sec (`1,600` `ArrayBuffer.slice(0)` transfers/sec across `sim` + `render`), risking worker starvation under CI CPU contention.
4. **Pointer-lock leak on test failure:** `afterEach` did not call `document.exitPointerLock()` if a test failed before line 280, leaving pointer lock / exit cooldown active for the following `copy fallback by flag` run.

## Fix (`apps/web/src/skeleton/skeleton.browser.test.ts`)
- Wait for **both** `document.pointerLockElement === p.canvas` **and** `p.sk.app.input?.isLooking() ?? true` before establishing `unturned` and dispatching mouse-look events.
- Throttle synthetic look delta dispatches (`movementX: 24, movementY: 6`) to `>= 16 ms` (`~60 Hz`) and re-lock attempts via `p.sk.app.input?.requestPointerLock()` (which safely catches rejected promises) to `>= 250 ms`.
- Exit pointer lock defensively inside `afterEach` so lock state never leaks across `describe.each(modes)` runs.

## Verification (Post-Edit)
- **5 consecutive runs** of `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/skeleton/skeleton.browser.test.ts`:
  - Run 1: `1/1` file (`13/13` tests) PASS (`18.51s`)
  - Run 2: `1/1` file (`13/13` tests) PASS (`16.64s`)
  - Run 3: `1/1` file (`13/13` tests) PASS (`16.39s`)
  - Run 4: `1/1` file (`13/13` tests) PASS (`19.29s`)
  - Run 5: `1/1` file (`13/13` tests) PASS (`18.05s`)
- `pnpm exec biome check apps/web/src/skeleton/skeleton.browser.test.ts` — PASS
- `pnpm --filter @arcward/web exec tsc --noEmit` — PASS
- `pnpm --filter @arcward/web exec vitest run --project node src/skeleton/` — PASS (`2/2` files, `10/10` tests)
- `node tools/check/src/cli.ts` — PASS
- `pnpm --filter @arcward/web run build` — PASS (`1358` modules)
