# Fix #641: `worldgen/terrain` rim-wall penetration clamping, raycast guards, and NaN tile/octave validation

- **Tool / Model:** Antigravity (`gemini-4-neon`, swarm worker `terrain-fix`)
- **Date:** 2026-12-08
- **Issue:** #641
- **Branch:** `antigravity/fix-641-worldgen-terrain-guards`

## What I did

Audited `packages/worldgen/src/terrain/**` (disjoint from all active PRs and sibling audits) and fixed three concrete correctness/robustness bugs without altering any valid finite terrain outputs or golden hashes:

1. **`packages/worldgen/src/terrain/ground.ts` (`sweepCapsule`):**
   - Clamped lateral penetration recovery in `resolvePenetration` to `[-uLimit, uLimit]`.
   - Extracted `computeRimBounds` and recomputed `tMax` / `rimNormal` against the shifted `start` whenever initial penetration recovery moves `start`, preventing capsules embedded against steep near-rim slopes from escaping past `u = ±(halfWidthM - radiusM)`.
   - Guarded non-finite `from`, `to`, and `radiusM` so invalid inputs cannot poison `steps = NaN` or teleport the capsule to `NaN`/`Infinity`.
2. **`packages/worldgen/src/terrain/raycast.ts` (`raycastGround`):**
   - Validated finite `from.{ts0,s,u,h}` at entry before `normalisePos` / `evalHeightNormalised` (preventing `NaN` propagation and bogus `hit: true` results when `from.h = -Infinity`).
   - Added a strict forward-progress guard (`tNext <= t`) in the sphere-tracing march loop so large `t` with tiny `dt < ulp(t)/2` cannot stagnate for `200_000` iterations, plus a defensive non-finite `cNext` exit.
3. **`packages/worldgen/src/terrain/layers.ts` & `tile.ts`:**
   - Guarded `Number.isNaN(level)` in `octavesForLevel` so it returns `0` instead of `NaN`.
   - Validated `Number.isSafeInteger(ts) && Number.isSafeInteger(tu)` in `generateTile`, throwing `RangeError` instead of silently producing `NaN`-filled height arrays.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/worldgen run typecheck`: PASS
- `pnpm --filter @arcward/worldgen run lint`: PASS (`127` files, `0` issues)
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/terrain/`: **6/6** files, **25/25** tests PASS (`9.33 s`, incl. `golden.test.ts`, `seam.test.ts`, `ground.test.ts`, `raycast.test.ts`, `base-height.test.ts`, `worker.test.ts`)
