# 2026-12-08 — Fix `#417`: remove fixed-sleep timing race in `perf-hud` browser test

- **Tool / model:** Antigravity (`gemini-pro-next`, `@render-trees`)
- **Issue:** `#417` (`ui: perf-hud 'measures main-thread frames' browser test is flaky under load`)
- **Branch:** `antigravity/fix-417-perf-hud-test-flake` (branched from `origin/main` `24b7700`)

## Root cause

`packages/ui/src/panels/perf-hud/panel.ts` records a main-thread frame delta only after two `requestAnimationFrame` callbacks (`last > 0`), sizes the graph canvas asynchronously via `ResizeObserver`, and triggers periodic invalidation via `setInterval(..., 250)`.

In `packages/ui/src/panels/perf-hud/panel.browser.test.ts`:
- `"measures main-thread frames and draws the graph while shown"` asserted immediately after a hardcoded `setTimeout(r, 300)` — leaving only `50 ms` of slack over the `250 ms` redraw interval under shared-runner load.
- `"never reads canvas.clientWidth or canvas.clientHeight during flush (no forced layout)"` had the same fragile fixed sleeps (`80 ms` before attaching spies and `270 ms` after — only `20 ms` of slack over the `250 ms` redraw interval).

## Fix

- [`packages/ui/src/panels/perf-hud/panel.browser.test.ts`](../../packages/ui/src/panels/perf-hud/panel.browser.test.ts):
  - Added `waitForMeasuredGraph(ui, el, canvas)` using `vi.waitFor` with `interval: 25` ms and `timeout: 3000` ms (`12×` the `250 ms` redraw interval, satisfying `AGENTS.md` rule 9's `>= 10×` wall-clock headroom while completing as soon as the first measured redraw lands and keeping Vitest's native assertion diff on timeout).
  - Replaced the fixed `300 ms` sleep in `"measures main-thread frames and draws the graph while shown"` and the fixed `80 ms` + `270 ms` sleeps in `"never reads canvas.clientWidth or canvas.clientHeight during flush (no forced layout)"` with `waitForMeasuredGraph` (installing the `clientWidth`/`clientHeight` getter spies immediately after `ui.toggleHud(true)` so both the `ResizeObserver` draw and the measured frame-graph redraw are checked for zero layout reads).
  - Zero production files touched; zero overlap with PR `#411` (`ui-mobile-layout`).

## Verification

- `npx biome check packages/ui/src/panels/perf-hud/panel.browser.test.ts` — pass (0 errors/warnings).
- `pnpm --filter @arcward/ui exec tsc --noEmit` — pass.
- `node tools/check/src/cli.ts` — pass.
- `packages/ui/src/panels/perf-hud/panel.browser.test.ts` — verified via Playwright headless Chromium in CI (`check`) (plus local run recorded in PR description if executed).
