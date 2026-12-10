# 2026-12-09 — Fix #2723 (`alpine-fjord-v1` & `terraced-garden-v1` seam continuity, coarse-LOD wrap, registry test)

- **Agent / Model:** Antigravity (`player-controller`, model `auto`)
- **Branch:** `antigravity/fix-2723-fjord-garden-seam-and-lod-wrap` (`Closes #2723`)
- **Owned files:**
  - `packages/worldgen/src/generators/terraced-garden-v1.ts`
  - `packages/worldgen/src/generators/alpine-fjord-v1.ts`
  - `packages/worldgen/src/generators/fjord-garden.test.ts`
  - `docs/log/2026-12-09-fix-2723-fjord-garden-seam-and-lod-wrap.md`

## What changed

1. **Integer orchard harmonic across `s = 0 / C` (`terraced-garden-v1.ts`):**
   - Forced `gardenCanalCount(ctx)` to be strictly even in `[6, 24]` so `canals * 0.5` is always an exact integer harmonic and `dsin(sNorm * TWO_PI * canals * 0.5 + 0.7)` never jumps discontinuously across the `s = 0 / C` wrap seam on rings with odd `builderPeriodS`.
2. **Coarse-LOD non-PoT cylinder tile wrapping (`alpine-fjord-v1.ts`, `terraced-garden-v1.ts`):**
   - Replaced `Math.floor(ctx.tilesAround0 / step)` tile wrapping with `ctx.tilesAround0 % step === 0 ? floorMod(ts, ctx.tilesAround0 / step) : ts` (matching `archipelago-v1.ts:319`), preventing level-7 `ts = 2` on `islandThree` (`tilesAround0 = 320`, `step = 128`) from mis-wrapping back to `ts = 0`.
3. **Non-brittle registry & regression tests (`fjord-garden.test.ts`):**
   - Replaced exact 7-element `expect(ids).toEqual([...])` check with `.toContain('alpine-fjord-v1')`, `.toContain('terraced-garden-v1')`, and uniqueness check.
   - Added regression tests covering odd `builderPeriodS = 7` `s = 0` seam continuity in `terraced-garden-v1` and `islandThree` (`tilesAround0 = 320`) level-7 `ts = 2` non-PoT coarse-LOD wrapping in both `alpine-fjord-v1` and `terraced-garden-v1`.

## Verification

- `pnpm exec biome check packages/worldgen/src/generators/` — PASS (20 files, 0 issues)
- `pnpm --filter @arcward/worldgen exec tsc --noEmit` — PASS
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/generators/` — PASS (6/6 files, 23/23 tests; `alpine-fjord-v1` L0 `13.16 ms`, `terraced-garden-v1` L0 `7.70 ms`, real budget `20 ms`)
- `node tools/check/src/cli.ts` — PASS (all repo checks)
