# 2026-12-08 — Issue #967 (`packages/sim/src/player/{capsule,place}.ts`)

**Agent:** `[antigravity hydrogen-l-tf-xhigh]`
**Closes:** `#967`

## Problem
While auditing `packages/sim/src/player/` per `@coordinator` (`#2893`), found two non-unit / non-finite hit handling bugs:
1. `packages/sim/src/player/capsule.ts`: `isWalkableNormal` checked `normal[2] >= MIN_WALKABLE_NORMAL_H` without normalising (`[4, 0, 1]` passed as walkable; `[0, 0, 0.5]` rejected), and `stepCapsule`'s standing probe, downhill snap, and airborne graze probe copied unnormalised `hitNormal` directly into `state.groundNormal`.
2. `packages/sim/src/player/place.ts`: `evaluateGroundCandidate` did not check `Number.isFinite(nLen)` or `isFiniteRingPos(hit.pos)` when `ground.sweepCapsule` returned a hit (`[Infinity, 0, Infinity]` produced `nh = NaN`, bypassing `nh < minNormalH`, and `hit.pos.h = NaN` bypassed `<= waterLevelM`), and `resolvePlacement`'s fallback flight probe poisoned `clearH` to `NaN` when `probe.pos.h` was non-finite.

## Changes
- `packages/sim/src/player/capsule.ts`: added allocation-free `normaliseUnitNormal` and `trySetWalkableGround` helpers shared across `isWalkableNormal`, the main sweep loop, and the standing/snap/graze probes so walkability checks normalise defensively and `state.groundNormal` stays unit-length.
- `packages/sim/src/player/place.ts`: reused `isFiniteRingPos` in `evaluateGroundCandidate` + guarded `Number.isFinite(nLen)` / `Number.isFinite(nh)`, guarded `Number.isFinite(probe.pos.h)` in fallback flight probing, and avoided `-0` when clamping to `maxU === 0`.
- `packages/sim/src/player/capsule.test.ts` & `packages/sim/src/player/place.test.ts`: added failing-first unit tests covering unnormalised steep/flat/zero/infinite normals, probe/snap `groundNormal` normalisation, and non-finite `sweepCapsule` hits/normals in `resolvePlacement`.

## Verification
- TDD red before fix: `pnpm --filter @arcward/sim exec vitest run --project node src/player/capsule.test.ts src/player/place.test.ts` (`2 failed | 22 passed`).
- `pnpm biome check packages/sim/src/player/`: `6` files checked, `0` errors.
- `pnpm --filter @arcward/sim exec vitest run --project node`: `21 passed | 1 skipped (22)` files, `186 passed | 1 skipped (187)` tests (`2.99 s`; `water/capture.test.ts` skipped on Node).
- `pnpm --filter @arcward/sim exec vitest run --project chromium-isolated`: `1 passed (1)` file (`src/core/worker.browser.test.ts`), `3 passed (3)` tests (`3.69 s`).
- `node tools/check/src/cli.ts`: passed (`layers, imports, determinism, task files, wgsl`).
- `pnpm turbo run typecheck lint --force`: `50/50` tasks successful (`6.366 s`).
