# Cave lighting pass budget raised to 0.65 ms (hero)

- Status: accepted
- Date: 2026-12-13
- Decided by: Paul (decision card in the project thread "Turn the living ring on by default", 2026-12-13 22:26 UTC: "Accept it: raise budget to 0.65 ms")
- Answers: [2026-12-13-m3-cave-lighting-budget.md](../questions/2026-12-13-m3-cave-lighting-budget.md)

## Context
The M3 plan gave `render-caves-lighting` a hero budget of `<= 0.35 ms`. After PR 5721 (#5714) the
isolated `CavesLightingPass` on Apple Metal 3 measures `0.3825 ms` p50 (`sky_shafts_1440p`) and
`0.6089 ms` p50 (`wall_mixed_1440p`). The whole cave scene at 1440p High measures `9.371 ms`
gpuSum p50 (`11.903 ms` p95), inside the `12.0 ms` frame budget.

## Decision
The hero budget for `CavesLightingPass` is `<= 0.65 ms` at 1440p. `caves-lighting` stays on by
default at High. The total hero frame budget (`<= 12.0 ms`) is unchanged and still applies to cave
scenes.

## Consequences
- #5714's remaining miss is cleared; the cave lighting row of the M3 exit gate passes.
- A future regression past 0.65 ms, or a cave scene over 12 ms, is a budget miss as before.
