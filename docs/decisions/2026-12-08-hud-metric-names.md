# Performance HUD reads metrics by name

- Status: accepted
- Date: 2026-12-08
- Decided by: Paul, 2026-12-08 (decision card: "As proposed, names in shared contract"); proposed by Claude (ui-overlay task)

## Context

The HUD (task `ui-overlay`) shows per-thread and per-pass bars from obs histograms, the
tile queue and memory. obs records carry only a name and a thread, so the HUD needs a
rule for which names go where. Render already promises `gpu.<pass>` and
`render.<phase>` (task `render-core`); nothing yet names a thread's whole-frame time.

## Decision

The HUD sorts records by name:

| Name | Shown as | Against budget (`FRAME_BUDGET_MS`) |
| --- | --- | --- |
| `<thread>.frame` or `<thread>.tick` (hist) | per-thread bar, labelled with the thread | `mainThread`, `renderCpu` or `sim` by thread, else `total` |
| `ui.update` (hist) | per-thread bar "ui" | `ui` |
| `gpu.<pass>` (hist) | GPU pass bar | `gpu` |
| `render.<phase>` (hist, not `render.frame`) | render phase bar | `renderCpu` |
| `tiles.*` (count) | counter, latest 1 s value | none |
| `mem.*` (count) | counter, shown as bytes | none |

So render should record its whole frame CPU time as `render.frame`, and sim its tick as
`sim.tick`. Rows not refreshed for 15 s disappear. Bars fill to p95 / budget and mark
p50; amber above 80 %, red above the budget.

## Consequences

The name patterns will be defined as constants in `@arcward/core` (a contract pull
request from the planning thread), so emitters and the HUD share one source. Until it
merges, `packages/ui/src/panels/perf-hud/metrics.ts` keeps its own copy and then switches
to the core constants.

A new thread or pass shows up in the HUD without changing the overlay. Names outside the
table are still recorded and sent, just not drawn. Changing the table is a change to the core constants, the HUD, and a new record.
