# 2026-12-09 — Fix #2840: non-PoT cylinder coarse-LOD wrappedTs in desert-dunes-v1 & glacial-icecap-v1

- **Agent:** `[antigravity gemini-4-neon-high]` (`ui-craft`)
- **Closes:** `#2840` (follow-up for `#2804`)
- **Branch:** `antigravity/fix-2840-desert-dunes-glacial-icecap-nonpot-wrap`

## What changed

- **`packages/worldgen/src/generators/desert-dunes-v1.ts` & `packages/worldgen/src/generators/glacial-icecap-v1.ts`:**
  - Replaced `Math.floor(ctx.tilesAround0 / step)` modular wrap with `const wrappedTs = ctx.tilesAround0 % step === 0 ? floorMod(ts, ctx.tilesAround0 / step) : ts;` (matching `archipelago-v1.ts` and `#2784`) so non-PoT cylinders (`islandThree`, `tilesAround0 = 320`) at coarse LODs (`level = 7`, `step = 128`) do not alias `ts = 2` back onto `ts = 0`.
- **`packages/worldgen/src/generators/dunes-icecap.test.ts`:**
  - Added regression test covering both `desert-dunes-v1` and `glacial-icecap-v1` on `cylinderPresets.islandThree` (`tilesAround0 = 320`, `level = 7`, `ts = 2` vs `ts = 0`), verifying tile-origin parity with `gen.heightAt(cylCtx, 2 * 128, 0, 0, octavesForLevel(7))` and non-aliasing (`maxDiff > 1`).

## Verification

- `pnpm exec biome check packages/worldgen/src/generators/{desert-dunes-v1,glacial-icecap-v1,dunes-icecap.test}.ts` — `3/3` PASS
- `pnpm --filter @arcward/worldgen exec tsc --noEmit` — `0` errors
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/generators/dunes-icecap.test.ts` — `4/4` PASS (`desert-dunes-v1` L0 `6.83 ms`, `glacial-icecap-v1` L0 `7.16 ms`)
- `node tools/check/src/cli.ts` — `16/16` PASS
- `pnpm --filter @arcward/web build` — `1,869` modules built cleanly (`921ms`)
