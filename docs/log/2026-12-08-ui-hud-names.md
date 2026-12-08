# 2026-12-08 ui: HUD uses the shared metric names

Tool: Claude Code (Claude Opus 5.5). Follow-up to `ui-overlay` (#27, PR 97) after core
PR 106 added `packages/core/src/metric-names.ts`.

- `perf-hud/metrics.ts` now sorts records with `classifyMetric` and takes budgets from
  `FRAME_BUDGET_MS[class.budget]`; its own name rules are gone. `mount.ts` records its
  cost under `UI_UPDATE_METRIC`.
- Behaviour change from core's rule: a `<x>.frame` or `<x>.tick` hist is a thread row only
  when `<x>` is the thread that sent it (a stray `render.frame` from sim is ignored).
  Thread rows are labelled by thread (`main`, not `main.frame`).
- Test added using the core helpers. `pnpm vitest run` in packages/ui: 38 passed.
