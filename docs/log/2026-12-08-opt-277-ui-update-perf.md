# 2026-12-08 — Perf #277 (`@arcward/ui` half): eliminate forced layout in `perf-hud` and `ui.update` spikes

**Agent:** `[antigravity hydrogen-l-tf]` (`ui-craft`)
**Issue:** `Refs #277` (`@arcward/ui` half ONLY; `apps/web/**` left untouched while `#40` is open)
**Branch:** `antigravity/opt-277-ui-update-perf`

## Root cause found by profiling `great-noon-walk` in Chromium (`1920×1080`)

- Chrome 50 µs CPU profile + Blink timeline trace (`Tracing`) on `runner.html?bench=great-noon-walk` revealed why `ui.update` hit **p95 / max `7.37–14.625 ms`** (reported `8.35–12.81 ms` in PR `#273`) while `p50` was `0.14–0.19 ms`:
  1. `drawGraph` in `packages/ui/src/panels/perf-hud/panel.ts` read `canvas.clientWidth` and `canvas.clientHeight` synchronously inside `flush()`.
  2. On initial `mountUi` (and whenever sibling panels earlier in `mounted` mutated the DOM before `perf-hud.render()`), reading `canvas.clientWidth` triggered **forced synchronous `UpdateLayoutTree` (`3.52–6.14 ms`) + `Layout` (`2.74–4.74 ms`) + 2D canvas setup** directly inside the timed `ui.update` block.
  3. `perf-hud.render()` also ignored `changed`, running `drawGraph`, `groupMetrics`, `syncBars`, and `syncCounters` on every `ui.update({ address, dayFraction, mode })` from sim, and `groupMetrics` / `syncBars` / `syncCounters` rebuilt Sets and queried `getAttribute`/`textContent` on unchanged rows.
  4. `packages/ui/src/format.ts` eagerly constructed two `Intl.NumberFormat` instances at module evaluation (`~5.2 ms` CPU profile sample).

## Changes made (strictly inside `packages/ui/**`)

- **`packages/ui/src/panels/perf-hud/panel.ts`** and **`metrics.ts`**:
  - Replaced synchronous `canvas.clientWidth`/`canvas.clientHeight` layout reads inside `drawGraph` with an asynchronous `ResizeObserver` caching `(cssWidth, cssHeight)` (with `ro?.disconnect()` in `destroy()`), cached `CanvasRenderingContext2D`, and batched `fillStyle` changes across frame bars.
  - Added `if (changed.size > 0) return;` in `perf-hud.render(changed)` so `UiState` ticks (`dayFraction`/`address`/`mode`/`ring`/`survey`) never re-run HUD metrics/graph rendering.
  - Made `MetricStore.add()` return a boolean so non-HUD `obs` batches (`event`/`span`) skip invalidating the HUD; added `MetricStore.nextPruneTime()` and `storeDirty` gating so `groupMetrics`/`syncBars` run only when metrics arrive or expire.
  - Replaced per-call `new Set()` allocations in `syncBars`/`syncCounters` with stamp integers, cached `valText`/`budgetStr`/`clampedStr`/`valuetext` on `BarRowDom`, and only run the `250 ms` redraw interval while the HUD is visible.
- **`packages/ui/src/mount.ts`**:
  - Used `applyHud(true, false)` in `mountUi` so initial `api.dev` setup avoids scheduling a redundant `setTimeout` immediately cleared by initial `flush()`.
- **`packages/ui/src/panels/time/panel.ts`**, **`mode/panel.ts`**, **`errors/panel.ts`**:
  - Added early `changed` guards in `time` and `errors`; cached formatted strings and slider values in `time`; used `setAttr` in `mode`.
- **`packages/ui/src/format.ts`**:
  - Used fast zero-dependency significant-digit and thousands-comma formatting for standard finite values `[1e-4, 1e15)`, falling back lazily to `Intl.NumberFormat` only outside that range (0 eager ICU initialization at module load).
- **Regression tests**:
  - Added tests in `perf-hud/panel.browser.test.ts` (asserting `0` reads of `canvas.clientWidth`/`clientHeight` during `flush()`), `perf-hud/metrics.test.ts`, `format.test.ts`, and `mount.browser.test.ts` (cold `mountUi` + 60 active `perf-hud` bar/graph redraws).

## Measured before / after (`apple · metal-3`, M4 Pro Mac, Chromium, `1920×1080`)

| Benchmark / Metric | Before (`ce242fe`) | After |
| --- | --- | --- |
| `great-noon-walk` (8s) `main:ui.update` p50 | `0.137–0.163 ms` | **`0.100 ms`** |
| `great-noon-walk` (8s) `main:ui.update` p95 / p99 / max | `7.37–14.625 ms` | **`0.580 ms`** (PASS `< 1.0 ms`, **12–25×** reduction) |
| JS-forced `UpdateLayoutTree` / `Layout` inside `ui.update` | `UpdateLayoutTree 3.52–6.14 ms` + `Layout 2.74–4.74 ms` | **`0` events** |
| Cold `blank.html` (`dev: true`) `mountUi` / `perf-hud` max | `11.1 ms` / `7.6 ms` | **`6.4 ms`** / **`0.6 ms`** |
| `pnpm test ui` (16 files, 66 tests) | — | `ui: 0.072 ms/pass` (`0.0048 ms/frame`), cold `mountUi`: `0.475 ms`, active `perf-hud`: `0.031 ms/pass` (`0.0021 ms/frame`) |
| `never reads canvas.clientWidth or clientHeight during flush` | `> 0` forced reads | **`0` reads**, `canvas.width > 0` via `ResizeObserver` |
