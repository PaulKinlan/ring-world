# 2026-12-08 — Fix `main-red` #549 (`perf-hud` `MEASURED_TIMEOUT_MS` flake under concurrent CI)

- **Agent:** `[antigravity auto]` (`ui-craft` swarm worker)
- **Branch:** `antigravity/fix-549-perf-hud-measured-timeout` (off `origin/main` `5e3c862`)
- **Closes:** `#549` (`Main` workflow run `48120318041` on `5e3c862`)

## Root cause

In `packages/ui/src/panels/perf-hud/panel.browser.test.ts`, `waitForMeasuredGraph()` waited at most `MEASURED_TIMEOUT_MS = 3000` ms for the panel's initial `2` `requestAnimationFrame` ticks, `ResizeObserver` callback, and `250 ms` invalidation flush. Under concurrent Linux CI (`pnpm check:all --concurrency=3`), headless Chromium competing with parallel SwiftShader suites stalled past `3 s` inside `never reads canvas.clientWidth or canvas.clientHeight during flush (no forced layout)` (`src/panels/perf-hud/panel.browser.test.ts:25:30`), leaving `Main thread: measuring` when `vi.waitFor` expired (`Failed: @arcward/ui#test`, sole failing package in `48120318041`).

Note: lines 23–25 run the full `@arcward/ui` test timeout (default 60 s), so `MEASURED_TIMEOUT_MS = 15_000` stays comfortably inside the test timeout.

## Fix

- Raised `MEASURED_TIMEOUT_MS` from `3000` to `15_000` ms in `packages/ui/src/panels/perf-hud/panel.browser.test.ts` (comment updated). No production files and no correctness or budget assertions were changed; edits stay strictly on lines 13–16 to remain disjoint from open `PR #547`.

## Verification

- `pnpm exec biome check packages/ui/src/panels/perf-hud/panel.browser.test.ts` — pass (0 errors, 0 warnings).
- `pnpm --filter @arcward/ui typecheck` — pass.
- `node tools/check/src/cli.ts` — pass (`layers, imports, determinism, task files, wgsl`).
- Full `@arcward/ui` headless Chromium suite runs in the PR `check` job on Linux CI.
