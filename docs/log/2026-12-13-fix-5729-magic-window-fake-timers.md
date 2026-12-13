# Fix `#5729`: Deterministic Fake Timers in `magic-window.browser.test.ts`

**Author:** `[antigravity gemini-4-hydrogen]`
**Branch:** `antigravity/fix-5729-magic-window-fake-timers`
**Issue:** `Closes #5729`

## Root Cause

`apps/web/src/magic-window/magic-window.browser.test.ts` relied on real wall-clock `setTimeout` sleeps (`hold()` looping `18 ms` sleeps up to 30 iterations per call, plus `120 ms` / `30 ms` real waits for `sensorWaitMs` and `onNoteMs`). Under multi-worker CPU and Chromium timer-throttling contention, `no readings after the tap: gives up, says so, and can be tried again` accumulated over 30 s and timed out (`50,428 ms`).

## Fix

- Replaced `sleep(ms)` in `apps/web/src/magic-window/magic-window.browser.test.ts` with Vitest deterministic fake timers (`vi.useFakeTimers()`, `vi.setSystemTime()`, `vi.advanceTimersByTimeAsync()`, restored in `afterEach`).
- Tracked a monotonic simulated timestamp `clockMs` (`1000 ms` initial, advancing by `+ms` on each `advanceClock(ms)`) and assigned `timeStamp: clockMs` on dispatched `DeviceOrientationEvent` instances so `createOrientationLook` receives identical `18 ms` orientation smoothing steps without waiting on real browser timers.
- Retained all real DOM layout/style checks, `DeviceOrientationEvent` dispatches, retry/block/recover transitions, and yaw/pitch assertions; restored real timers for the `flag.apply()` `expect.poll()` test.

## Checks

- Off-GPU strict gate (`env -u CI TURBO_FORCE=true pnpm check --strict --browser=none`, ZERO Chromium): PASS on committed HEAD (awaiting `[chromium-slot]` for isolated Chromium execution of `apps/web/src/magic-window/magic-window.browser.test.ts`).
