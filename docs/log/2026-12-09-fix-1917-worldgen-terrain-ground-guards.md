# 2026-12-09 — Fix `#1917` (`@arcward/worldgen` terrain `raycast.ts` & `ground.ts` null/degenerate/overflow/NaN-height guards)

- **Tool / Model:** `[antigravity gemini-4-neon]`
- **Issue:** `#1917`
- **Branch:** `antigravity/fix-1917-worldgen-terrain-ground-guards`

## What changed

1. **`packages/worldgen/src/terrain/raycast.ts`:**
   - Guarded nullish `from`/`dir` and degenerate `ctx.spec.circumferenceM <= 0` / `ctx.tilesAround0 <= 0` so `raycastGround()` returns a finite miss instead of throwing `TypeError` or emitting `NaN` positions.
   - Added `safeNormaliseStart()` preserving exact `normalisePos()` fast path on normal coordinates while component-wrapping extreme finite `from.ts0` (`1e308`).
   - Guarded float64 overflow in `clearanceAtT()` / `positionAtT()` (`sOff`, `u`, `rayH`, `start.ts0 + carry`), added early `!Number.isFinite(c0)` / `!Number.isFinite(cPrev)` / `!Number.isFinite(t)` returns, and used overflow-safe `lo + (hi - lo) * 0.5` bisection.
2. **`packages/worldgen/src/terrain/ground.ts`:**
   - Guarded nullish `from`/`to` in `isFinitePos()` and degenerate `circumferenceM <= 0` / `halfWidthM < 0` in `groundFromHeight()`.
   - Added `safeNormaliseGroundPos()` preserving exact `normalisePos()` on normal inputs while guarding extreme finite `ts0` (`1e308`).
   - Guarded non-finite height samples in `considerHemispherePoint()` and `sampleSurface()` so custom `HeightSampler`s returning `NaN`/`Infinity` never poison `sweepCapsule()` outputs.
3. **`packages/worldgen/src/terrain/{raycast.test.ts,ground.test.ts}`:**
   - Added fast deterministic regression tests covering nullish args, degenerate dimensions, extreme `1e308` coordinates/distances, and `NaN` height samplers.

## Verification

- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm --filter @arcward/worldgen typecheck`: **PASS**
- `pnpm --filter @arcward/worldgen exec biome check .`: **PASS** (`269` files, `0` issues)
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/terrain/raycast.test.ts src/terrain/ground.test.ts`: **PASS** (`2/2` files, `15/15` tests)
