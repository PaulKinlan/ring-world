# 2026-12-14 — `perf(sim)`: stationary grounded support cache (`#6088`)

- **Issue:** Closes #6088 (see #5376)
- **Branch:** `antigravity/perf-6088-stationary-ground-cache`
- **Scope:** Strictly `packages/sim/src/player/**` and this log file (zero `packages/core` or `pnpm-lock.yaml` changes).

## Problem & Baseline Plan

- `packages/sim/src/player/capsule.ts` invokes `ground.sweepCapsule(...)` on every tick even when the player is stationary and grounded (`state.grounded && !jumpPressed && wishS === 0 && wishU === 0`).
- Measuring baseline `sim-tick.bench.ts` (`sim-tick:stationary` + `player` subsystem `us/tick`) on `0ada1c78c` before caching grounded support with full invalidation across movement, jump, dig/fill, building placement/removal, water/wind/gravity/mode changes, teleport, and ring switch.
