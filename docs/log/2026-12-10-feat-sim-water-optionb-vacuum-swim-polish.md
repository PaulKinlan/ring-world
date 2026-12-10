# 2026-12-10 — Sim Water O'Neill Option B Dry Glass Bays, Vacuum Honesty, Craft/Glider Isolation & Sprint-Swim Cap (`packages/sim/src/water/**`)

- **Agent:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Branch:** `antigravity/feat-sim-water-optionb-vacuum-swim-polish`
- **Scope (`6` files):** `packages/sim/src/water/{state.ts,system.ts,controller.ts,public.ts,water.test.ts}` + this log. Strictly disjoint from `packages/core`, `packages/sim/src/index.ts`, `packages/sim/src/thermals/`, `packages/sim/src/player/`, `packages/sim/src/craft/`, `apps/web/`, `.wat`/`.wasm` binaries, and `pnpm-lock.yaml`.

## What Changed

1. **Defaulted O'Neill Option B `3L+3W` multi-tile `absS(pos)` dry glass-bay honesty (`state.ts`, `system.ts`, `public.ts`):**
   - Exported zero-alloc `resolveSimWaterOptionBBandPairs(spec)` (normalizing even `6`, odd `3`, and omitted/non-finite `bands` on `ends === 'caps'` + `generator === 'oneill-banded-v1'` -> `3` pairs; Option A `bands < 2` and open rings -> `0`), `SIM_WATER_OPTION_B_MARGIN_FRAC = 0.015`, and multi-tile wrap-safe `isSimWaterPosInOneillWindow(spec, pos)`.
   - Gated `water/system.ts` before invoking `waterAt(...)` so O'Neill Option B transparent glass skylight bays stay strictly `'dry'` with `0` wasted `waterAt` calls even when custom/host water providers are attached.
2. **Vacuum ring surface-water honesty (`state.ts`, `system.ts`, `public.ts`):**
   - Exported `isSimWaterVacuumRing(spec)` (`atmosphere.density <= 0` when `atmosphere` is explicitly declared; partial test fixtures omitting `atmosphere` remain untouched).
   - Gated `water/system.ts` so airless vacuum rings remain strictly `'dry'` with `0` `waterAt` calls.
3. **Active Craft / Glider dry-isolation (`system.ts`):**
   - Checked `isCraftControllingView(world) || isGliderControllingView(world)` in `water/system.ts` (`order: 50`) so flying Flycycles, Personal Ships, and active MV2 Gliders reset `WaterState` cleanly to `'dry'` instead of leaking stale lake/river samples while airborne (preserving Tier-1 Suit wading/swimming and glider deep-water plunge detection).
4. **Bare-`/` `?flags=traversal-feel` sprint/strider swim-speed cap (`controller.ts`):**
   - Clamped horizontal wish speed (`move.moveS`, `move.moveU`) to `<= (move.run ? RUN_SPEED_MPS : WALK_SPEED_MPS)` inside `waterStep` right before `stepSwim`, fixing the `+20%`–`+56%` overspeed bug when `?flags=traversal-feel` (`9.0–11.7 m/s` run/strider) enters deep water while keeping `stepSwim` 100% bit-exact with `water-kernel.wasm` & `stepFlatSwimBatch`.

## Verification

- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/biome check packages/sim/src/water/`: **10 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/sim/tsconfig.json --noEmit`: **0 errors**
- `@arcward/sim` Node Vitest (`src/water/`, `src/player/`, `src/craft/system.test.ts`): **8/8 active files, 108/108 PASS (`1.46 s`)**
  - `water/wasm/wasm.test.ts`: **6/6 PASS** (`wadeBatch(20x512) = 0.0453 ms (7.39x)`, `flatSwimBatch(10x1000) = 0.0773 ms (2.45x)`, 100% bit-exact TS/WASM parity)
  - `water/water.test.ts`: **25/25 PASS**
  - `player/*` + `craft/system.test.ts`: **100% PASS** (`hilly sprint = 41.56 us/tick`, `base = 21.11 us/tick`, `craft = 8.02–8.37 us/tick`)
