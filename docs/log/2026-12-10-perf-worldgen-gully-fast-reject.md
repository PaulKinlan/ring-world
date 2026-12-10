# 2026-12-10 — Bit-Exact Fast-Reject & Lattice Hash Memoization for `gullyDepth`

- **Author:** `[antigravity auto]` (started on `opus-5.5-high`, switched to `auto` on 18% quota)
- **Branch:** `antigravity/perf-worldgen-gully-fast-reject` (off `origin/main` `e29ad3949`)
- **Scope (`3` files):**
  - `packages/worldgen/src/water/carve/streams.ts`
  - `packages/worldgen/src/water/carve/streams.test.ts`
  - `docs/log/2026-12-10-perf-worldgen-gully-fast-reject.md`

## Why This Change (Profile-Driven)

A full CPU profile of all `packages/worldgen/src/` jobs on the `great` preset (`amber-hollow`) showed that 49 hand-written WAT/WASM kernels already cover terrain base heights, material classification, water network, placement, shapes, overview, ecology, weather, and volume. The largest remaining pure-TS hot spot on `genTile` was `carveInSet` (`~0.38–0.43 ms/tile`), of which ~60% came from `gullyDepth` in `water/carve/streams.ts` running 3 `hash2` calls + `smoothstep` for every dry land sample across the `67×67 = 4,489` tile grid even though `< 1%` of samples ever fall inside a gully.

## What Changed (`packages/worldgen/src/water/carve/streams.ts`)

1. **Exact 0-hash band rejection:** `centre = (line + 0.5 + jitter + mean) * 160` with `jitter ∈ [-0.2, 0.2)` and `mean ∈ [-0.18, 0.18)`, so any sample whose across-flow offset `c - line * 160` lies outside `(16.699, 143.301)` cannot come within `GULLY_HALF_M = 2.5 m` of the gully centre and returns `0` immediately (guarded by `|c| < 1e9` so astronomical synthetic cell sizes stay bit-exact).
2. **Exact 1-hash meander-band rejection:** once `jitter` is known, `|mean * 160| < 28.8 m`, so any sample with `|c - (line + 0.5 + jitter) * 160| >= 31.301 m` returns `0` before computing cell-edge `smoothstep` or meander `vnoise`.
3. **Referentially transparent last-lattice memoization:** neighbouring tile samples share `(seed, line)` and `(seed, line, x0)` on the jitter and meander lattice; caching the last exact `f64` hash values avoids redundant `hash2` calls with zero behavioural or ordering difference.
4. **Edge-fade reordering:** moved the cell-edge `smoothstep` after both early rejections; every path still returns `0` when outside the cell or edge band.

## Measurements & Verification

- **Bit-exact differential parity (`streams.test.ts`):** `Object.is(gullyDepth(...), gullyDepthRef(...)) === true` across `> 100,000` samples covering all 8 flow directions, multiple cell sizes (`64 m`, `256 m`, `2,000 m`, `4,096 m`, and extreme `2e12 m`), cell edges, interleaved province/cell order, and invalid inputs.
- **Goldens:** `packages/worldgen/src/terrain/golden.test.ts` (20 tiles per preset) PASSES 100% unchanged.
- **Micro-benchmark (`measureBudget` in `streams.test.ts`, 67×67 tile sweep, `factor=1.00`, 5 repeats):**
  - `gullyDepth` fast-reject: **`0.1752–0.1888 ms/tile`** vs unoptimized reference **`0.4861–0.5009 ms/tile`** (**`2.64x–2.82x` speedup** on gullies alone).
  - Full `carveInSet` stage (`great` L0/L4/L8): **`0.38–0.43 -> 0.26–0.29 ms/tile`** (**`~1.5x`** on carving; ~`1.05–1.15x` end-to-end on `genTile`, which stays bounded by base-height WASM, allocation, materials, and per-sample call overhead).
- **Off-GPU checks:**
  - `pnpm --filter @arcward/worldgen exec biome check src/water/carve/streams.ts src/water/carve/streams.test.ts`: PASS
  - `pnpm --filter @arcward/worldgen typecheck`: PASS
  - `pnpm --filter @arcward/worldgen exec vitest run --project node --repeats 5 src/water/carve/streams.test.ts`: PASS
  - `pnpm --filter @arcward/worldgen exec vitest run --project node src/water/carve/carve.test.ts src/terrain/golden.test.ts`: PASS (`11/11`)
  - `pnpm check --browser=none`: PASS in `46 s` (`14/14` Turbo tasks across `@arcward/worldgen`, `@arcward/sim`, `@arcward/web`, `@arcward/collector`, `17/17` repo checks, `37/37` collector node files / `286/286` tests).
  - Full `pnpm check` on `[chromium-slot]` (latest `origin/main` merged in, `pnpm install --frozen-lockfile --prefer-offline` first): **`pnpm check passed on 502a1c240 in 30 s`** (`17/17` repo checks `2.6 s`, `@arcward/worldgen:test:browser` **`22/22` files / `33/33` tests in `5.9 s`**, `@arcward/web:test:node` `270/270` / `1,536/1,536`, `@arcward/sim:test:node` `83/84` / `633/634`, `@arcward/collector:test:node` `37/37` / `286/286`).
