# Session log: fix #403 (bench visual ref-* scene discovery)

- **Tool / Model:** Antigravity (`hydrogen-l-tf-xhigh`)
- **Date:** 2026-12-08
- **Issue:** #403 (`found`, `bug`, `size-S`)
- **Branch:** `antigravity/fix-403-bench-visual`

## Cause

`tools/bench/visual/visual.test.ts` assumed exactly 4 `tools/bench/scenes/ref-*.ts` files exist (`ref-first-light`, `ref-from-the-ridge`, `ref-into-the-star`, `ref-long-dusk`), both via strict `.toEqual([...])` / `.toHaveLength(4)` assertions and by unconditionally comparing/reading baseline PNGs for every `ref-*.ts` scene discovered on disk. Adding a new M1.5 scene (such as `tools/bench/scenes/ref-high-day.ts` behind `flags: ['render-clouds']` in `#159` / PR #366) before its baseline PNGs are generated broke 3 tests in `visual.test.ts` and caused default `runVisualSuite` runs to fail with `no-baseline`.

## Changes

- `tools/bench/visual/runner.ts` (+ `index.ts`):
  - Exported `CORE_REFERENCE_VIEW_IDS` (`['ref-first-light', 'ref-from-the-ridge', 'ref-into-the-star', 'ref-long-dusk']`).
  - Added `filterRunnableReferenceScenes`, so default comparison runs (`!updateBaselines && !shots?.length`) still enforce all 4 core views (failing if a core baseline is ever removed) and automatically include any additional `ref-*.ts` view once its baseline PNG exists, while skipping unbaselined additions until `--update` or `--shots` is used.
  - Updated `buildShotUrl` to forward `scene.flags` (`?flags=...`) cleanly when present.
- `tools/bench/visual/visual.test.ts`:
  - Checked `discoverReferenceScenes()` contains all `CORE_REFERENCE_VIEW_IDS` and valid `ref-*` prefixes rather than exact array length 4.
  - Required matching `320x180` software + `1920x1080` hardware PNG pairs for all `CORE_REFERENCE_VIEW_IDS` and any extra `ref-*` scene that has either baseline committed, skipping newly added `ref-*.ts` files with no baselines yet.
  - Updated the `runVisualSuite` integration check to verify all `CORE_REFERENCE_VIEW_IDS` plus any baselined extras pass and appear in the HTML comparison report.
  - Added unit test verifying a synthetic `tools/bench/scenes/ref-high-day.ts` with `flags: ['render-clouds']` and no baseline yet is discovered, skipped by default comparison, included when `--update`/`--shots` or a baseline PNG is added, and gets `?flags=render-clouds` via `buildShotUrl`.

## Checks

Run locally on `darwin-arm64` (headless Chromium `apple · metal-3`) after the final edit:

- `pnpm --filter @arcward/tool-bench test`: **6/6 files, 25/25 passed** (`7.78 s`, `visual/visual.test.ts` `7/7` including live 4-view comparison `6.50 s`, zero skips).
- `pnpm check`: `node tools/check/src/cli.ts` passed (`layers, imports, determinism, task files, wgsl`) + Turbo `3 successful, 3 total` (`@arcward/tool-bench:typecheck`, `lint`, `test` — all 25 tests passed).
