# 2026-12-08: Runtime guards for `@arcward/input` (`#740`)

Author: `[antigravity hydrogen-l-tf-xhigh]`
Issue: `#740` (`found`, `bug`, `size-S`)
Branch: `antigravity/fix-740-input-guards`

## Summary

Hardened `@arcward/input` runtime option parsing, frame timestamps, and lifecycle subscriptions against non-finite (`NaN`, `Infinity`, `-Infinity`) and out-of-domain inputs without regressing `#524`:

- **`packages/input/src/wheel.ts` (`createWheelLimiter`):** Added finite/sign validation on `maxBurstPx` (`> 0` and finite, else `WHEEL_MAX_BURST_PX = 240`) and `maxRatePxPerMs` (`>= 0` and finite, else `WHEEL_MAX_RATE_PX_PER_MS = 1.5`). Verified failure before fix (`maxBurstPx: 0`, `NaN`, `-10`, `maxRatePxPerMs: NaN`, `-1` producing `0` instead of `100` clamped output) and pass after fix.
- **`packages/input/src/capture.ts` (`startInput`):**
  - Replaced plain finiteness helper with domain-specific helpers `nonNegFiniteOr`, `positiveFiniteOr`, and `deadZoneOr` (`>= 0 && < 1`).
  - Preserved the `#524` `stickRadiusPx` invariant (`Number.isFinite(v) ? Math.max(1, v) : 56`) so finite non-positive `stickRadiusPx` still clamps to `1` while non-finite values fall back to `56`.
  - Guarded `keyLookFrame(t)` against non-finite rAF timestamps (reschedules next frame without applying unbounded `dt` yaw/pitch jumps) and guarded `publish(timeMs)` against non-finite event timestamps by falling back to `performance.now()`.
  - Guarded `onLookingChange` and `onTouchStick` to return a no-op unsubscribe after `stop()` instead of adding listeners after teardown.
- **Tests:**
  - `packages/input/src/wheel.test.ts`: Added `#740` unit test covering non-finite and non-positive wheel limiter options.
  - `packages/input/src/touch.browser.test.ts`: Added `#740` test for non-finite `keyLookFrame` rAF timestamps (`#524` `stickRadiusPx: 0` -> `1` clamp regression coverage already in `touch.browser.test.ts`).
  - `packages/input/src/input.browser.test.ts`: Added `#740` test for invalid gamepad/touch/drag options, non-finite `keydown` `timeStamp`, and post-`stop()` listener guards.

## Verification

- `pnpm --filter @arcward/input test` (Mac GPU lock `#1890`, released `#1891`):
  - **5 passed (5)** test files, **82 passed (82)** tests (`2.12s` total):
    - `src/gamepad.test.ts` (`node`, 6 tests, 2ms)
    - `src/wheel.test.ts` (`node`, 7 tests, 2ms)
    - `src/bindings.test.ts` (`node`, 7 tests, 3ms)
    - `src/touch.browser.test.ts` (`chromium-isolated`, 22 tests, 510ms): `[touch budget] 1,000 touch pointermove events, median 0.850 ms, min 0.635 ms, max 1.225 ms over 20 runs`
    - `src/input.browser.test.ts` (`chromium-isolated`, 40 tests, 1113ms): `[input budget] 1000 events (750 pointerrawupdate, 250 key), median 0.740 ms, min 0.495 ms, max 1.715 ms over 20 runs`; `[input budget] gamepad poll, 2 pads: 0.87 us per poll`
- Off-GPU post-`origin/main` fast-forward checks (`36fdc56`):
  - `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
  - `pnpm lint` (`biome check .`): PASS (`Checked 1230 files in 408ms`, 0 errors)
  - `pnpm exec turbo run typecheck --affected`: PASS (`@arcward/input` + `@arcward/web`, 2/2 tasks in `1.024s`)
  - `pnpm --filter @arcward/input exec vitest run --project node`: PASS (`3/3` files, `20/20` tests in `262ms`)
