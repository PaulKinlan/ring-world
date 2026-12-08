# 2026-12-08: fix #163 (rate-limit trackpad wheel deltas for fly speed)

Tool / model: Antigravity (Gemini 4 Neon High).
Issue: #163 (`found`, `size-S`).

## Problem

On macOS, a two-finger trackpad swipe fires a 60–120 Hz stream of `wheel` events (plus OS
inertia) totalling thousands of `deltaY` pixels in less than a second. Because `@arcward/input`
added raw scaled `deltaY` directly to `wheelAccum`, and `@arcward/sim` steps fly speed by one
decade per 4 notches of 100 px (`2026-12-08-fly-camera-controls`), a single casual swipe could
jump fly speed straight to 1,000 km/s.

## What I did

- `packages/input/src/wheel.ts`: added `createWheelLimiter` (`WHEEL_MAX_BURST_PX = 100`,
  `WHEEL_MAX_RATE_PX_PER_MS = 0.5` = 5 notches/s = 1.25 decades/s), a zero-allocation
  per-event clamp + signed leaky-bucket rate limiter:
  - Discrete mouse wheel clicks (~100 px every ≥ 200 ms) pass through 100% unmodified
    (4 notches = 1 decade, matching decision `2026-12-08-fly-camera-controls`).
  - Gentle trackpad adjustments (≤ 8 px per 16 ms frame) pass through 100% unmodified.
  - Fast macOS trackpad swipes + inertia (e.g. 6,000 px over 0.8 s) are smoothly capped to
    ~4.9 notches (~1.2 decades) instead of slamming straight to 1,000 km/s.
  - Single huge pixel or page-mode (`deltaMode = 2`) events are clamped to 1 notch (100 px).
  - Direction reversals respond immediately, while 1 px jitter cannot exploit extra budget;
    out-of-order timestamps never move the monotonic clock backwards.
- `packages/input/src/capture.ts`: wired `createWheelLimiter()` into `onWheel`, resetting it
  on `releaseAll` (`blur`/`visibilitychange`/`stop`) and skipping snapshot writes when the
  limited delta is `0` (e.g. horizontal-only trackpad swipes).
- `packages/input/src/index.ts`: exported `createWheelLimiter`, `WheelLimiter`, and constants.
- `packages/input/src/wheel.test.ts`: 6 Node unit tests covering discrete mouse clicks,
  gentle trackpad motion, fast trackpad swipe + inertia, single large/page events, instant
  direction reversal + jitter immunity, and non-finite/non-monotonic inputs.
- `packages/input/src/input.browser.test.ts`: added browser regression test verifying a
  40-event `-120 px` trackpad burst is capped near 1 notch rather than 4,800 px.

## Measurements & Checks

- `@arcward/input` `typecheck` and `lint`: passed (12 files, 0 issues).
- Node unit tests (`bindings`, `gamepad`, `wheel`): 14/14 passed.
- Chromium browser tests: 26/27 passed locally (including the new trackpad burst test and all
  existing wheel/budget tests: 1,000 events median **0.390 ms** vs 2 ms budget; 2-pad gamepad
  poll **0.75 µs** vs 100 µs budget). The unrelated `takes pointer lock on click` test timed
  out on local macOS headless Chromium; full suite verified on Linux CI (`PR checks/check`).
