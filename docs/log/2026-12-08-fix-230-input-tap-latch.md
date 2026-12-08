# 2026-12-08 — Fix #230 (`input: latch fast discrete key/mouse/pad taps across 60 Hz sim ticks`)

- **Tool / model:** Antigravity (Gemini 4 Neon High)
- **Issue:** #230 (`found`, `size-S`)
- **Branch:** `antigravity/fix-230-input-tap-latch`

## What changed

1. **`packages/input/src/tap-latch.ts`** (new pure module):
   - Defines `TAP_LATCH_MS = 25` (~1.5 sim ticks at 60 Hz) and `DISCRETE_BUTTON_MASK = INPUT_BUTTONS.jump | INPUT_BUTTONS.flyToggle | INPUT_BUTTONS.survey`.
   - `createTapLatch(actionCount, latchMs)` tracks press timestamps and remaining latch expiries in fixed-size typed arrays (zero allocation on the hot path).
   - Fast taps (`heldMs < latchMs`) remain high in `InputSnapshot.buttons` until `latchMs` has elapsed so the 60 Hz sim worker is guaranteed to observe the rising edge.
   - Holds lasting `>= latchMs` clear immediately on release with zero timer overhead; continuous actions (`run`, `crouch`) and movement axes are never latched.
2. **`packages/input/src/capture.ts`**:
   - Added optional `tapLatchMs?: number` to `InputOptions` (default `25`; `0` disables latching).
   - Wired `createTapLatch` into `press`, `release`, `publish`, and a single shared expiry timer (`scheduleLatch` / `onLatchTimer`) that reschedules cleanly for overlapping taps and guards against early `setTimeout` wakeups without spurious publishes.
   - `releaseAll` (`blur`, `visibilitychange: hidden`, `setBindings`, `stop`) cancels the timer and clears all pending latches immediately.
   - Hot-path pointer/WASD events do zero `performance.now()` or timer work while no discrete tap is latched.
3. **`packages/input/src/index.ts`**:
   - Exported `createTapLatch`, `DISCRETE_BUTTON_MASK`, `TAP_LATCH_MS`, and `type TapLatch`.
4. **Tests (`packages/input/src/tap-latch.test.ts`, `packages/input/src/input.browser.test.ts`)**:
   - 6 Node unit tests covering fast-tap latching, expiry pruning, long-hold immediate release, continuous-action exclusion, overlapping taps, re-press/reset, and `latchMs = 0`.
   - Browser tests verifying 0 ms taps of `KeyE`, `KeyF`, `Space`, and mouse-bound `Mouse0 -> survey` remain latched immediately and clear after expiry, while `ShiftLeft` (`run`) and `blur`/`stop()` clear immediately.

## Review follow-up

- **Monotonic processing clock (`PRRT_kwDOWKvz287BBrun`):** DOM handlers (`keydown`/`keyup`/`mousedown`/`mouseup`) now measure hold duration on the monotonic `performance.now()` processing clock while retaining `e.timeStamp` on `InputSnapshot.timeMs`, so queued events delivered back-to-back after a main-thread stall still latch for the full 25 ms window (+ delayed-delivery regression test in `input.browser.test.ts`). `pollGamepads(timeMs)` continues using its caller-supplied processing clock.
- **Re-press low gap (`PRRT_kwDOWKvz287BBrvL`):** Upgraded `createTapLatch` to a 3-phase per-action state machine (`IDLE -> LATCHED -> GAP`) so re-pressing a discrete button before latch expiry forces a full `25 ms` LOW interval after the first pulse before rising again (either held or pulsed for a second fast tap), guaranteeing sim observes every rising edge (+ unit and Chromium regression tests).
- **`jump` in fly mode (`PRRT_kwDOWKvz287BBru7`):** `@arcward/input` is Layer 1 and has no knowledge of walk vs fly mode, and `packages/core` shares `INPUT_BUTTONS.jump` between walk-jump and fly-up. Kept `jump` in `DISCRETE_BUTTON_MASK` to resolve #230 (holds `>= 25 ms` still release immediately) and filed contract follow-up `#242` (`core/input: add discrete press counters or separate flyUp bit in InputSnapshot`).
- **Live Cloudflare preview verification (`https://antigravity-fix-230-input-tap-latch-arcward.kinlan-test.workers.dev/r/tessaly-dawn?flags=survey-pointer&alt=2000`):** Default 0 ms `page.keyboard.press('e')` immediately triggered `Survey (Arch): bar-ba, Water, 24,900 km`, and 0 ms `page.keyboard.press('f')` immediately toggled `Flying` -> `Walking` (`crossOriginIsolated: true`, 0 errors).

## Verification & Measurements

- `pnpm test input`: 5/5 test files, 52/52 tests passed (Node + Chromium isolated).
  - Main-thread 1,000-event budget: `median 0.435–0.655 ms` (budget `2 ms`).
  - Gamepad 2-pad poll budget: `1.30–1.43 µs/poll` (budget `100 µs`).
- `pnpm --filter @arcward/input typecheck && pnpm --filter @arcward/input lint`: PASS.
- `node tools/check/src/cli.ts`: `repo checks passed: layers, imports, determinism, task files`.
