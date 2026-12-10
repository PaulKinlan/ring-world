# 2026-12-10 — M3-D Caves: Multi-Tile Option B `3L+3W` Exclusion & Full 24/24 Generator Profiles

- **Agent:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Branch:** `antigravity/feat-m3-worldgen-caves-optionb-24gen`
- **Scope:** `packages/worldgen/src/caves/{profiles.ts,types.ts,entrances.ts,sdf.ts,index.ts,public.ts,caves-v2.test.ts}` + `docs/log/2026-12-10-feat-m3-worldgen-caves-optionb-24gen.md` (zero edits to `packages/core`, `packages/worldgen/src/index.ts`, `packages/worldgen/src/generators/`, or `pnpm-lock.yaml`).

## Summary
Completed full **24/24** built-in generator parity and multi-tile O'Neill Option B (`3L+3W`) glass-strip hardening across `packages/worldgen/src/caves/`:
- **`profiles.ts`, `index.ts`, `public.ts`:**
  - Added tailored geological cave profiles for our 23rd & 24th live generators (`mangrove-deltas-v1` `root-hall` tidal mangrove root-vaults, `obsidian-steppes-v1` `ember-tube` fractured obsidian lava-tubes & basalt rift caverns) -> **24/24** explicit coverage (neutral `1.0` for `'ring-v1'` & future-slug fallback).
  - Updated `optionBCaveWindowPairCount(spec)` to normalize defaulted `ends === 'caps'` + `generator === 'oneill-banded-v1'` (omitted `bands`) to `3` pairs alongside even `6` and odd `3`.
  - Exported `ONEILL_CAVE_WINDOW_MARGIN_FRAC = 0.015`, multi-tile `isCavePosInOneillWindow(spec, ts0, s, marginFrac)` (`ts0 * TILE_BASE_M + s` + `floorMod`), and `resolveCaveProfileForSpec(spec)` (auto-mapping defaulted Option B/Option A cylinders while leaving open `'ring-v1'` 100% neutral).
- **`types.ts`, `entrances.ts`, `sdf.ts`:**
  - Switched `getCaveContext` to `resolveCaveProfileForSpec(ctx.spec)` and unified `entrances.ts` (sinkholes, cave mouths, starwells) & `sdf.ts` (`resolveColumnState`) onto multi-tile `isCavePosInOneillWindow`.
- **`caves-v2.test.ts`:**
  - Verified all `>= 24` live generators resolve to non-null tailored themes (except neutral `'ring-v1'`), pinned TS vs WASM parity across `volcanic-caldera-v1`, `mangrove-deltas-v1`, and `obsidian-steppes-v1`, pinned defaulted `oneill-banded-v1` (`bands: undefined`) Option B exclusion, and verified multi-tile `isCavePosInOneillWindow` wrap equivalence.

## Checks & Measurements
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `biome check packages/worldgen/src/caves/`: **0 issues**
- `tsc -p packages/worldgen/tsconfig.json --noEmit`: **0 errors**
- `@arcward/worldgen` Node Vitest (`src/caves/`): **4/4 files PASS** (golden bit-exact, `caves.test.ts`, `wasm.test.ts`, `caves-v2.test.ts`).
