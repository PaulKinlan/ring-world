# Log: #5410 — Freeze `sim` clock at target `?t=` during `?benchShot=1` captures

- **Tool / Model:** Antigravity (Gemini)
- **Issue:** Closes #5410
- **Branch:** `antigravity/fix-5410-benchshot-freeze-clock` (from `origin/main` `fd7b59293`)
- **Date:** 2026-12-12

## Problem

In `apps/web/src/bench/entry.ts` (`?benchShot=1` / `shotOnly` path), `sim` continued ticking at `timeScale = 1` across `app.firstFrame`, `settleMs`, and tile-upload settle waits. Because `render` passes `view.timeS` into tree wind sway (`packages/render/src/trees/pass.ts`, `impostor-draw.wgsl:194`), water wave phase, and cloud drift, scenes with dense foreground foliage (`ref-high-day`, `ref-under-the-plate`) captured different wind-sway phases depending on cold vs warm startup/settle latency (`2.54%–5.43%` pixel drift on `ref-high-day`).

## Changes

- **`apps/web/src/bench/shot-clock.ts`** (new):
  - `resolveBenchShotTargetTimeS(app, opts)`: computes the exact target `timeS` from `timeForT(app.spec, pos, initialDayFraction ?? app.address?.t ?? DEFAULT_START_DAY_FRACTION)` (falling back to `view.timeS` when `spec` is absent).
  - `freezeBenchShotClock(app, opts)`: sends `{ v: PROTOCOL_VERSION, type: 'setTimeScale', x: 0 }` followed by `{ v: PROTOCOL_VERSION, type: 'setTime', timeS }` so `sim`'s clock is frozen and any ticks elapsed between `sendRing` and `app.started` are reset back to the exact requested `?t=`.
- **`apps/web/src/bench/entry.ts`**:
  - Captures `initialDayFraction = app.address.t` before `app.started` resolves (avoiding any URL-sync drift) and invokes `freezeBenchShotClock(app, { initialDayFraction })` immediately after `app.started` resolves in the `shotOnly` (`?benchShot=1`) branch only. Scripted `?bench=` runs (`attachBench`) remain untouched and continue advancing time normally.
- **`apps/web/src/bench/shot-clock.test.ts`** (new):
  - 4 unit tests covering `setTimeScale: 0` + `setTime` ordering and reset after pre-start drift, `DEFAULT_START_DAY_FRACTION` fallback for omitted/NaN `?t=`, `view.timeS` fallback when `spec` is absent, and safe no-op when `app`/`sim` is missing.
- **`tools/bench/visual/baselines/software/{ref-high-day,ref-into-the-ground,ref-under-the-plate}.png`** and **`tools/bench/visual/baselines/manifest.json`**:
  - Coordinated refresh of the 3 foliage/water/cloud-animated 320x180 Metal 3 baselines (inspected before/after/diff PNGs confirming 100% of changed pixels are tree-canopy wind sway, ocean specular wave glints, and cloud edge phase; zero regressions). The 4 static-phase views (`ref-first-light`, `ref-from-the-ridge`, `ref-into-the-star`, `ref-long-dusk`) stayed at `0.00%–0.01%` changed and were left untouched.

## Verification & Measurements (`apple · metal-3`)

- `pnpm --filter @arcward/web exec biome check src/bench/` — 27 files, 0 issues.
- `pnpm --filter @arcward/web exec vitest run --project node src/bench/shot-clock.test.ts src/bench/shot-clean-view.test.ts` — 2/2 files, 10/10 tests passed.
- Before baseline refresh (frozen clock vs old unfrozen baselines): `ref-high-day` shifted `5.39%–5.43%` (3106–3129 px, mean Δ=2.82–3.13) and `ref-under-the-plate` shifted `2.22%–2.36%` (1280–1359 px) solely on foliage sway, ocean glints, and cloud edges.
- After refreshing those 3 baselines:
  - Back-to-back `CI=true pnpm --filter @arcward/tool-bench run test:browser` run 1: **16/16 PASS** (`ref-first-light` 0.00%, `ref-from-the-ridge` 0.00%, `ref-high-day` 0.15%, `ref-into-the-ground` 0.04%, `ref-into-the-star` 0.00%, `ref-long-dusk` 0.01%, `ref-under-the-plate` 0.23%).
  - Back-to-back `CI=true pnpm --filter @arcward/tool-bench run test:browser` run 2: **16/16 PASS** (`ref-from-the-ridge` 0.00%, `ref-first-light` 0.00%, `ref-high-day` 0.56%, `ref-into-the-ground` 0.02%, `ref-into-the-star` 0.00%, `ref-long-dusk` 0.01%, `ref-under-the-plate` 0.06%).
  - Long-settle latency stress test (`node tools/bench/visual/cli.ts --shots ref-high-day,ref-under-the-plate --settle-ms 2500`): **PASS** (`ref-high-day` **0.17%** / 96 px, `ref-under-the-plate` **0.18%** / 104 px), proving cold vs warm settle latency no longer shifts foliage wind-sway phase.
- Full `CI=true pnpm install --frozen-lockfile && CI=true pnpm check` recorded on the pull request for the final head commit.
