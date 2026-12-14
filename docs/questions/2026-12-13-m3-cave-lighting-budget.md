# Cave lighting is still over its 0.35 ms GPU budget after the fixes: accept, keep optimising, or turn it off by default?

- Status: answered (see ../decisions/2026-12-13-m3-cave-lighting-budget.md)
- Asked: 2026-12-13 by Claude Code (Opus 5.5), for #4853 (M3 exit gate)
- Blocks: closing #4853

## Context
The M3 plan (`docs/plan/2026-12-09-future-milestones.md`, Wave M3-D) gives `render-caves-lighting`
a hero budget of `<= 0.35 ms`. After PR 5721 (#5714) the isolated `CavesLightingPass` on Apple
Metal 3 measures `0.3825 ms` p50 (`sky_shafts_1440p`, coalesced) and `0.6089 ms` p50
(`wall_mixed_1440p`, half resolution), per `docs/log/2026-12-13-perf-m3-post-fix-metal3-verification.md`
(PR 5839). The whole cave scene at 1440p High is `9.371 ms` gpuSum p50 (`11.903 ms` p95), inside
the `12.0 ms` frame budget. Decision `2026-12-13-m3-living-ring-graduation` (point 5) keeps
`caves-lighting` gated on clearing its budget, yet it is on by default at High today.

## Options
a) Accept it: raise the pass budget to `0.65 ms`. Cave lighting stays on at High; M3 can close.
b) Keep it on and optimise before M3 closes: a new task aims for `0.35 ms`; M3 stays open until a
   real-GPU run passes.
c) Turn it off by default: caves remain, shafts and suit-lamp lighting become opt-in until the pass
   clears `0.35 ms`. M3 can close without it.

## Recommendation
a). The 0.35 ms figure was a planning estimate, and the whole cave scene fits the frame budget with
room to spare. Nothing changes in code until Paul answers.
