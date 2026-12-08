# Fix #337: Reconcile hero-tier water GPU budget docs to 1.2 ms

- **Date:** 2026-12-08
- **Tool / model:** Antigravity (`auto`)
- **Issue:** #337 (docs-only)
- **Branch:** `antigravity/docs-337-water-hero-budget`
- **Contracts changed:** None (`packages/core/src/budgets.ts` already sets `GPU_PASS_BUDGETS_MS.hero.water = 1.2`, keeping the hero frame total at exactly `12.0 ms`).

## Changes
Aligned the three remaining `1.5 ms` hero-tier water GPU budget references with `docs/design/34-rendering-pipeline.md` (line 189, hero column sum `0.6 + 1.2 + 0.6 + 0.4 + 0.6 + 2.2 + 2.2 + 0.5 + 1.2 + 0.5 + 1.4 + 0.6 = 12.0 ms`), `packages/core/src/budgets.ts` (`GPU_PASS_BUDGETS_MS.hero.water = 1.2`), and proposed decision `docs/decisions/2026-12-08-render-hifi-contract-choices.md` (item 8, pending Paul's acceptance):
- `docs/design/35-water.md`: updated proposed hero-tier figure from `1.5 ms` to `1.2 ms` (referencing design 34's 12.0 ms hero column alongside the 0.6 ms laptop line inside 08's 8 ms budget).
- `docs/tasks/render-water.md`: updated hero budget reference from `1.5 ms` to `1.2 ms`.
- `docs/tasks/contract-water.md`: updated hero budget reference from `1.5 ms` to `1.2 ms` pointing to `GPU_PASS_BUDGETS_MS.hero.water`.

## Verification
- Verified hero column arithmetic in `docs/design/34-rendering-pipeline.md` lines 181–193 equals `12.0 ms`.
- Confirmed via `grep` that zero `1.5 ms` water GPU budget references remain across `docs/design/` and `docs/tasks/`.
- `node tools/check/src/cli.ts`: PASS.
