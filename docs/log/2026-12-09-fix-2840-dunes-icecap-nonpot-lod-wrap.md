# 2026-12-09 — Fix #2840: `desert-dunes-v1` & `glacial-icecap-v1` Non-PoT Cylinder Coarse-LOD Wrap

- **Agent:** `[antigravity hydrogen-l-tf-high]` (`render-terrain`)
- **Branch:** `antigravity/fix-2840-dunes-icecap-nonpot-lod-wrap`
- **Issue:** `Closes #2840`

## Root Cause & Fix
In `packages/worldgen/src/generators/desert-dunes-v1.ts` (`L222-223`) and `packages/worldgen/src/generators/glacial-icecap-v1.ts` (`L215-216`), `tilesAtLevel = Math.max(1, Math.floor(ctx.tilesAround0 / step))` wrapped non-power-of-two cylinder tile coordinates prematurely at coarse LOD levels (e.g., on `islandThree`, where `tilesAround0 = 320`, `level = 7`, `step = 128`, `Math.floor(320 / 128) = 2` caused `ts = 2` to wrap back to `ts = 0`, placing tile 2 at `s = 0` instead of `ts0 = 256` / `16,384 m`).

- Replaced with `const wrappedTs = ctx.tilesAround0 % step === 0 ? floorMod(ts, ctx.tilesAround0 / step) : ts;` in both `desert-dunes-v1.ts` and `glacial-icecap-v1.ts` (matching `archipelago-v1.ts:319` and `#2784`).
- Added a dedicated `islandThree` (`tilesAround0 = 320`, `level = 7`, `ts = 2`) regression test in `packages/worldgen/src/generators/dunes-icecap.test.ts` verifying exact origin height match (`octavesForLevel(7)`) and distinct heights vs `ts = 0`.

## Verification
- `pnpm exec biome check packages/worldgen/src/generators/{desert-dunes-v1.ts,glacial-icecap-v1.ts,dunes-icecap.test.ts}`: **0 issues**
- `pnpm --filter @arcward/worldgen exec tsc --noEmit`: **0 errors**
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/generators/`: **8/8 files, 30/30 tests PASS** (`desert-dunes-v1 L0: 7.70 ms`, `glacial-icecap-v1 L0: 13.31 ms`)
- `node tools/check/src/cli.ts`: **all 16 repo checks PASS** (including `test-hygiene`)
