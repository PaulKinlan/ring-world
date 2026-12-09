# 2026-12-08 — Fix `#899`: terrain sweep/raycast norm overflow & coarse tile `ts * step` precision wrap

**Tool / model:** `[antigravity gemini-4-neon]`
**Issue:** `#899`
**Branch:** `antigravity/fix-899-terrain-overflow`

## Context

Post-merge audit of `#862` (`packages/worldgen/src/water/fine/carve.ts`), `#868` (`apps/web/src/postcard/{png-meta,compose}.ts`), `#876` (`packages/ringspec/src/{draw,generate,validate}.ts`), and `packages/worldgen/src/{terrain,ecology,life,worker.ts}` found those merged modules clean and uncovered three deterministic numerical edge-case bugs in `packages/worldgen/src/terrain/`:

1. **`sweepCapsule` (`packages/worldgen/src/terrain/ground.ts`):**
   - Opposing huge finite endpoints (e.g., `u = -1e308 -> 1e308` or `h = -1e308 -> 1e308`) overflow `du = tPos.u - f.u` / `dh = tPos.h - f.h` to `±Infinity`, producing `steps = NaN` and `posAtFraction(..., 0)` returning `u: NaN, h: NaN`.
   - Finite deltas exceeding `1e154` (e.g., `du = 1e200`) overflow `Math.sqrt(ds*ds + du*du + dh*dh)` and `horizLen` to `Infinity`, zeroing `fwdU` and producing `Infinity * 0 = NaN` when starting on the rim boundary (`tMax === 0`).
2. **`raycastGround` (`packages/worldgen/src/terrain/raycast.ts`):**
   - Unscaled `Math.sqrt(dir[0]^2 + dir[1]^2 + dir[2]^2)` overflows to `Infinity` for `|dir| ~ 1e200` and underflows to `0` for `|dir| ~ 1e-200`, causing valid non-unit rays to falsely miss.
3. **`generateTile` (`packages/worldgen/src/terrain/tile.ts`):**
   - `baseTs0 = ts * step` multiplies before wrapping `ts` modulo `tilesAround(level)` (`tilesAround0 / step`). For safe integers such as `ts = ±(2^50 + 1)` at `level = 12` (`step = 4096`), `ts * step` exceeds `Number.MAX_SAFE_INTEGER` (ULP 512), rounding away `carry` across columns and corrupting tile heights, materials, and seams.

## Changes

- **`packages/worldgen/src/terrain/ground.ts`**:
  - Added deterministic `scaledNorm3` (max-abs scaling + `Math.sqrt`, avoiding banned `Math.hypot`) and max-abs scaled horizontal unit direction `(fwdS, fwdU)`.
  - Guarded non-finite deltas `(ds, du, dh)` with finite rim-clamped early return, guarded `tMax === 0 && rimNormal` directly before marching (both shifted and unshifted starts), guarded non-finite shifted `target`, and guarded `steps` when `dist * tMax` is non-finite.
- **`packages/worldgen/src/terrain/raycast.ts`**:
  - Normalized `dir` via `maxAbs = Math.max(|dir[0]|, |dir[1]|, |dir[2]|)` before computing `Math.sqrt(nx^2 + ny^2 + nz^2)`, eliminating both overflow (`1e200`) and underflow (`1e-200`).
- **`packages/worldgen/src/terrain/tile.ts`**:
  - Wrapped `ts` modulo `tilesAround0 / step` via `floorMod` before multiplying by `step` so `baseTs0` stays an exact integer in `[0, tilesAround0)` while preserving the returned `key: { level, ts, tu }`.
- **Tests:** Added TDD regression tests in `packages/worldgen/src/terrain/{ground.test.ts,raycast.test.ts,seam-suite.ts}` (confirmed all 3 failed before the fix and pass after).

## Verification

- `node tools/check/src/cli.ts`: PASS (0 violations)
- `pnpm --filter @arcward/worldgen typecheck`: PASS
- `pnpm --filter @arcward/worldgen lint`: PASS (`biome check .`, 0 fixes)
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/terrain/ground.test.ts src/terrain/raycast.test.ts src/terrain/seam.test.ts src/terrain/golden.test.ts src/terrain/base-height.test.ts`: PASS (`5/5` files, `26/26` tests in `17.32s`, including golden terrain fingerprints)
