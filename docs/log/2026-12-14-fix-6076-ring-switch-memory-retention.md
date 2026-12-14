# 2026-12-14 — Fix `#6076`: Memory Retention Across `A -> B -> A` Ring Switches

- **Tool / Model:** Antigravity (`gemini-4-hydrogen`, `@render-taa`)
- **Branch:** `antigravity/fix-6076-ring-switch-memory-retention`
- **Issue:** `#6076` (`Closes #6076`)

## Investigation (In Progress — Off-GPU Static & Node Audit)

Tracing `instant-class-switch` (`app.updateRing`) across `apps/web`, `packages/render`, `packages/worldgen`, and `packages/sim` to locate unbounded ring-keyed / tile-keyed / buffer / cache retention on `A -> B -> A` transitions.
