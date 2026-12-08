# Reconcile hero-tier water GPU budget across design and task docs (#337)

- **Date:** 2026-12-08
- **Agent:** Antigravity (Gemini 4 Neon)
- **Branch:** `antigravity/fix-337-water-budget-docs`
- **Issue:** #337 (`design: hero-tier water GPU budget is 1.2 ms in 34 but 1.5 ms in 35 and the water tasks`)

## What I did

Audited every reference to the water pass GPU budget across `packages/core`, `docs/design/`,
`docs/tasks/`, `docs/shaders/`, and `docs/decisions/`:

- `packages/core/src/budgets.ts` (`GPU_PASS_BUDGETS_MS.hero.water`), `packages/core/src/quality.test.ts`,
  `docs/design/34-rendering-pipeline.md`, `docs/shaders/README.md`, `docs/shaders/03-post-and-debug.md`,
  `docs/decisions/2026-12-08-hero-gpu-budget.md`, and `docs/decisions/2026-12-08-render-hifi-contract-choices.md`
  all agree on **`0.6 ms` laptop / `1.2 ms` hero**, so the twelve per-pass hero budgets sum to
  exactly `12.0 ms` (`FRAME_BUDGET_MS.gpuHero`) and the laptop column sums to `7.8 ms`
  (`<= FRAME_BUDGET_MS.gpu` of `8.0 ms`).
- `docs/tasks/render-waterfalls.md` (`0.4 ms` laptop, `1 ms` hero, inside the water line) already
  fits inside `0.6 ms` / `1.2 ms` without conflict.
- Three documents still carried the earlier `1.5 ms` hero figure from before design 34 balanced
  the 12.0 ms hero column:
  - `docs/design/35-water.md`: updated the GPU budget sentence to `1.2 ms` at the hero tier
    (inside the 12 ms hero budget in 34) and `0.6 ms` at the laptop integrated-GPU tier (inside
    the 8 ms budget in 08), citing `GPU_PASS_BUDGETS_MS` in `core/budgets.ts`.
  - `docs/tasks/render-water.md`: updated `Needs a real GPU` budget from `1.5 ms hero` to
    `1.2 ms hero`.
  - `docs/tasks/contract-water.md`: updated the hero-tier water budget note from `1.5 ms` to
    `1.2 ms` in `GPU_PASS_BUDGETS_MS.hero.water`, matching 34.

No changes to `packages/core` were needed because `GPU_PASS_BUDGETS_MS.hero.water` is already
`1.2`.

## Checks

- `TURBO_SCM_BASE=origin/main pnpm check` — passed (`repo checks passed: layers, imports, determinism, task files, wgsl`; docs-only change, 0 affected code packages).
- `pnpm --filter @arcward/core test` — 9/9 test files, 72/72 tests passed (verifying `GPU_PASS_BUDGETS_MS.hero.water === 1.2`, hero sum `12.0 ms`, laptop `water === 0.6`, laptop sum `7.8 ms`).
