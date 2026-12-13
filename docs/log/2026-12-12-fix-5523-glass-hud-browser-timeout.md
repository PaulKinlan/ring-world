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

- **Off-GPU strict check (`6bdb8a0ae`):** `TURBO_FORCE=true pnpm check --strict --browser=none` -> `pnpm check passed on 6bdb8a0ae in 23 s` (`21/21` repo checks in `3.4 s`; `4/4` uncached Turbo tasks in `18.23s` — `@arcward/web` `lint` `1406` files, `typecheck`, `vite build`, `test:node` `374/374` files / `2298/2298` tests; `bundle-budget: passed`).
- **Standalone Chromium soak (`85ab98a11`, after merging `origin/main` `62b90b0ee`):** `5/5` consecutive `vitest run --project chromium-isolated src/glass-hud/glass-hud.browser.test.ts` runs passed (`2/2` tests per run; test 2 took `56ms`, `58ms`, `58ms`, `57ms`, `57ms`).
- **Targeted strict check (`85ab98a11`):** `pnpm install --frozen-lockfile --prefer-offline && TURBO_FORCE=true pnpm check --strict` -> `pnpm check passed on 85ab98a11 in 31 s` (`21/21` repo checks in `2.5 s`; `4/4` uncached Turbo tasks in `14.795s` — `@arcward/web` `lint` `1407` files, `typecheck`, `vite build`, `test:node` `375/375` files / `2302/2302` tests; `bundle-budget: passed`; targeted `chromium-isolated` `4/4` / `15/15` in `6.96s` with `glass-hud.browser.test.ts` `56ms`; `chromium` `1/1` / `9/9` in `4.51s`).
- **Full 4-worker `@arcward/web` browser suite (`85ab98a11`):** `pnpm --filter @arcward/web test:browser` passed all `128/128` `chromium-isolated` files (`448/448` tests; `glass-hud.browser.test.ts` `2/2` in `59ms`) + `chromium` (`22 passed | 1 skipped (23)`, `73 passed | 2 skipped (75)` in `26.78s`, pre-existing `skeleton-shared.browser.test.ts` skip).
- Final head commit additionally verified via uncached `TURBO_FORCE=true pnpm check --strict` (receipt posted on `PR #5528`).
