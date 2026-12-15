# 2026-12-15: Keep `probeCache` across immutable `ringV1GroundFor` sweeps & break concave uphill slide chatter (#6473)

Tool: Antigravity (`worldgen-terrain`).
Issue: `#6473` (Refs `#5374`, `#5376`).
Branch: `antigravity/perf-sim-tick-sweep-cache` (from `origin/main@6fcc87c7b`).

## Root Cause
Live mobile telemetry (`session 7e961da4`, `/r/kansu-fadar/ba-bil/-130.97,1.522?class=small`, `shared: false`, `genWorkers: 1`) showed `sim.tick` jumping from `0.10 ms` to `4` consecutive spans of `8.2–10.9 ms` (`0.11–0.13 ms` desktop).

Two compounding causes were confirmed:
1. **`packages/sim/src/player/capsule.ts` (`stepCapsule`):** Spawn on `/r/kansu-fadar/ba-bil/-130.97,1.522?class=small` (`ts0: 1, s: 38, u: 1522`) sits on a ~27% concave uphill slope (`n ≈ [-0.26, -0.05, 0.96]`). Under default `traversal-feel` (`feelStepHeightM > 0`), `useWasmSlide` is false (`capsule.ts:534`). Walking uphill causes each straight tangent chord to intersect the curving concave hemisphere `< 1 cm` ahead, burning all `MAX_SLIDE_ITERS = 4` micro-sweeps (~5 mm each, lifting only `SKIN_WIDTH_M = 1e-4`), still leaving `remHoriz > 1e-4`, and then executing the 3-sweep terrain-conform fallback (`upHit` + `fwdHit` + `downHit`) — **7 `ground.sweepCapsule` calls per tick**.
2. **`packages/worldgen/src/terrain/ground.ts` (`groundFromHeightImpl` / `ringV1GroundFor`):** `sweepCapsule` called `probeCache.beginSweep()` unconditionally on every sweep, wiping the 512-entry `(ts0, s, u) -> z` float64 cache 7 times per tick and triggering `1,520–2,083` full 12-octave `heightAt` evaluations in a single tick.

*(Note: `shared: false` `SnapshotWriter.publish()` in `packages/sim/src/worker.ts:522` sits outside `obs.begin('sim.tick')`..`obs.end(span)` at `worker.ts:491-520`.)*

## Changes
- `packages/worldgen/src/terrain/ground.ts`: Added `immutable = false` to `groundFromHeightImpl`. `ringV1GroundFor(ctx)` passes `immutable = true` so `probeCache.beginSweep()` runs once at construction and the 512-slot `(ts0, s, u) -> z` cache persists across consecutive intra-tick and inter-tick sweeps with 0-ULP parity, while mutable `groundFromHeight(...)` callers keep per-sweep invalidation.
- `packages/sim/src/player/capsule.ts`: Extended `recordSlideChatter` (`groundedWalkableChatter` guard) and seeded `scratchSlideTrack` from `state.groundNormal` when `startedGrounded && !jumpPressed` so same-normal (`dot > 0.999`) walkable micro-deflections (`<= 1 cm` with `> 2 cm` remaining travel) transition straight to terrain-conform in 4 sweeps/tick instead of burning 7 sweeps/tick.
- Added unit tests in `packages/worldgen/src/terrain/ground-sweep-cache.test.ts` and `packages/sim/src/player/capsule.test.ts`.

## Measurements (`kansu-fadar/ba-bil/-130.97,1.522?class=small`, uphill walk `moveY=1`)
- **Before:** `7` sweeps/tick (`t=4..9`), `1,520–2,083` `heightAt` evals/tick, `1.01–2.04 ms` cold / `0.70–1.04 ms` warm on Apple M4 Max.
- **After:** `4` sweeps/tick (`t=3..9`), `411–653` `heightAt` evals/tick (even uncached), `0.36–0.98 ms` cold / `0.22–0.37 ms` warm on Apple M4 Max (`~3–4×` faster; steady-state flat/convex ticks remain `2` sweeps / `0.10 ms`).

## Checks
- `@arcward/worldgen` & `@arcward/sim` Node suites: passed.
- Full `pnpm check --strict --browser=none` run recorded on final commit in PR.
