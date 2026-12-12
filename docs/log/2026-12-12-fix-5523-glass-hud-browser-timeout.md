# 2026-12-12: Fix Flaky `glass-hud.browser.test.ts` Clean View Timing & Timeout (`#5523`)

Resolved the intermittent 4-worker parallel Chromium flake reported in `#5523` inside `apps/web/src/glass-hud/glass-hud.browser.test.ts`.

## Root Cause

Inspection of `apps/web/src/glass-hud/controller.ts`, `apps/web/src/glass-hud/panel-tracker.ts`, and `apps/web/src/glass-hud/glass-hud.browser.test.ts` identified two compounding causes:

1. **`MutationObserver` microtask vs. `ResizeObserver` timing race:** `PanelTracker.sync(false)` exits early unless `dirty` is already `true` (`panel-tracker.ts:375`). Toggling `document.documentElement.classList.add('aw-clean')` / `.remove('aw-clean')` marks `dirty = true` asynchronously in `MutationObserver`'s microtask callback, whereas the test called `ctrl.tick()` synchronously before yielding microtasks and never re-invoked `ctrl.tick()` inside `waitUntil(...)`. Whenever initial `ResizeObserver` settled before the initial paint completed under 4-worker load, `captureDirtyPanels()` consumed `dirty = true`, leaving `dirty === false` on the synchronous `ctrl.tick()` and spinning `waitUntil` until timeout even if given an unbounded wait.
2. **Tight `1500ms` timeout & `5ms` spin under parallel load:** `waitUntil` used a `1500ms` default timeout and `5ms` poll interval, providing insufficient headroom under 4-worker Chromium CPU contention.

## Fix

In `apps/web/src/glass-hud/glass-hud.browser.test.ts`:

- Widened `waitUntil` default timeout from `1500ms` to `10_000ms`, changed the poll interval from `5ms` to `16ms` (reducing main-thread timer churn), and added an optional `onPoll?: () => void` callback invoked per poll interval.
- Flushed microtasks (`await Promise.resolve()`) after `.aw-clean` class toggles so `MutationObserver` marks `PanelTracker` dirty deterministically before `ctrl.tick()`, and passed `() => ctrl.tick()` as `onPoll` for asynchronous transition waits.
- Registered `MessageChannel` ports in `cleanupPorts` during test cleanup (`afterEach`) so ports close deterministically even on early assertion failure.

## Verification

- Pending off-GPU `TURBO_FORCE=true pnpm check --strict --browser=none` and `[chromium-slot]` uncached `TURBO_FORCE=true pnpm check --strict` runs (to be recorded on latest commit before marking Ready).
