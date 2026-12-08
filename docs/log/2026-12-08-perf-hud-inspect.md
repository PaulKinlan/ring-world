# 2026-12-08 perf-hud click-to-inspect sparkline & 1-click JSON export (#288)

Tool: Antigravity (`hydrogen-l-tf-xhigh`), swarm worker `light`.

## What I did

Implemented `#288` strictly inside `packages/ui/src/panels/perf-hud/**`, `packages/ui/src/style.ts`,
and this log (`0` overlap with active UI/integration PRs `#477`, `#479`, `#480`):

- `packages/ui/src/panels/perf-hud/frames.ts`: added `FrameRing.clear()` so switching or clearing
  an inspected metric reuses its 120-sample ring buffer without reallocating.
- `packages/ui/src/panels/perf-hud/metrics.ts`:
  - Preserved `count`, `p99`, and `max` on stored `HistEntry` summaries and shared `histKey(th, n)`.
  - Captured `gpu` adapter info and `quality.*` event metadata on `MetricStore.add` without changing
    its dirty-return contract for event-only batches (`false`).
  - Added `buildPerfSnapshot(store, state, api, frames, now, jsHeapBytes?)` outputting
    `{ capturedAt, url, adapter, quality, mainThread, histograms, counters }`.
- `packages/ui/src/panels/perf-hud/panel.ts` & `packages/ui/src/style.ts`:
  - Converted each bar label `.aw-name` into an accessible toggle `<button aria-pressed>` (`>= 24×24`
    CSS target) and made `.aw-bar-row` click-selectable. Clicking a bar lazily allocates a single
    `120`-sample `FrameRing` (zero allocations when unselected), plots a `#7cc4ff` sparkline +
    dashed budget guide over dimmed main-thread bars, shows `.aw-hud-inspect` readout, and toggles
    cleanly off on second click or stale expiry.
  - Added 1-click `.aw-hud-copy` (`Copy JSON`) button in `.aw-hud-head` exporting formatted
    `PerfSnapshot` JSON via `api.copyText ?? navigator.clipboard.writeText`, falling back to a
    selectable readonly `.aw-link` `<input>` if clipboard access is denied.
- Tests (`packages/ui/src/panels/perf-hud/metrics.test.ts` and `panel.browser.test.ts`): covered
  `gpu`/`quality.start` metadata capture, `buildPerfSnapshot`, `FrameRing.clear()`, click-to-inspect
  sparkline toggle + row node identity + live sample updates, and clipboard / fallback export.

## Checked

- `pnpm exec biome check packages/ui`: PASS (`Checked 48 files in 36ms`, `0` errors).
- `pnpm --filter @arcward/ui run typecheck` and `@arcward/web run typecheck`: PASS (`0` errors).
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`).
- `pnpm --filter @arcward/ui test` (Node + Chromium): **18 passed (18)** files, **107 passed (107)**
  tests (`4.26s`):
  - `src/style.test.ts` (1/1), `src/panels/perf-hud/metrics.test.ts` (6/6)
  - `src/a11y.browser.test.ts` (3/3, `151 ms`), `src/panels/perf-hud/panel.browser.test.ts` (8/8, `142 ms`)
  - `src/mount.browser.test.ts` (16/16, `2488 ms`): `ui cold mount (dev:true): 0.505 ms`,
    `ui active perf-hud: 0.026 ms per pass, 0.0017 ms per frame`, `ui panel perf-hud: 0.0008 ms per frame`
- `pnpm exec turbo run typecheck lint test --affected --concurrency=3`: **6 successful, 6 total**
  (`@arcward/ui` + `@arcward/web`, including `@arcward/web` browser `9 passed (9)`, `59 passed (59)` in `12.55s`).

## Left unfinished

- Open PR (`Closes #288`), wait for CI + Copilot / 15-min cutoff, verify on preview URL, and squash-merge.
