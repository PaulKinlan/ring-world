# 2026-12-12 — Track B Auto-Research Hill-Climbing Iteration #1: Eliminating `64 m` Water-Carve Seam Thrash (`Refs #5376`)

Design: [docs/design/64-perf-dashboard-and-hill-climbing.md](../design/64-perf-dashboard-and-hill-climbing.md)  
Issue: [#5376](https://github.com/PaulKinlan/ring-world/issues/5376)

## 1. Engine Profiling & WAT/WASM vs TS Decision Scoring

V8 CPU profiling (`node --inspector/promises`, `100 µs` sampling across `@arcward/worldgen` + `@arcward/sim`) identified `packages/worldgen/src/water/carve/valley.ts` (`gatherRegion` + `pointSetFor` + `carveInSet`) as the #1 non-WASM JS/TS CPU bottleneck:

- Striding or crossing any `64 m` tile boundary in `heightAt`, `waterAt`, `ground.sweepCapsule`, or `raycastGround` thrashed `valley.ts`'s 1-slot `pointSet` cache (`pointCtx, pointTs0, pointUb`), forcing a full `gatherRegion` rebuild on every boundary toggle (`5.154 ms` vs `0.57 µs`/call same-block on `great-noon-walk`; `3.846 ms` vs `0.88 µs`/call on `first-light`).
- Scoring with `classifyWatVsTsCandidate` (`tools/bench/src/auto-research/wat-vs-ts.ts`):
  - `carvePoint_seam_cache_thrash` (`9.13 ms` seam batch, heap/array lookups): **`ALGO_TS_FIRST`** (`roi: 142`).
  - `gatherRegion_voronoi_dedup_sort` (`27.14 ms` L8 cold, `provinceCarve` callbacks + array dedup): **`ALGO_TS_FIRST`** (`roi: 178`).
  - `carveInSet_single_point_wasm_vs_ts` (`0.16 ms` inner scalar math): **`SKIP`** (`roi: 11`, JS->WASM boundary marshaling exceeds single-point gain; batch tile rasterization already uses `tile-seg-kernel.wasm` / `tile-gully-lake-kernel.wasm`).

## 2. Interleaved `ABBAABBA` Hypothesis Ledger

| Hypothesis | Scope & Mechanism | Parity (`0-ULP` `Object.is`) | `ABBAABBA` (`8/8` pairs) Baseline -> Candidate | Verdict |
| --- | --- | --- | --- | --- |
| `H1-point-cache-4x4` | Extract [point-cache.ts](../../packages/worldgen/src/water/carve/point-cache.ts) (`83` LOC): direct-mapped `4x4` (`16`-slot) sliding-window `CarveSet` block cache indexed by `(mod4Safe(ts0) << 2) \| mod4Safe(ub)`, lazy slot alloc, `#899` safe up to `2^53`, exception-safe tag clearing, `resetPointCache()` invalidation | PASS (`400/400` height + `WaterInfo` `Object.is`, `great` + `first-light` + `7e10` wrap) | `4.8547 -> 0.3519 ms` (`2000x` seam `carvePoint`) | **KEEP** (`-92.8%`, `13.80×`, `8/8` wins, zero IQR overlap) |
| `H2-gather-voronoi-dedup` | Replace `gatherRegion` `Math.sqrt` bisector checks with squared bound + skip `candIds.includes()` on non-wrapping `2k+1 < periodS` | PASS (`144` exact province-list checks) | `4.1644 -> 3.9603 ms` (`200x` `small` L12 `gatherRegion`) | **REVERT (`revert-neutral`)** (`-4.9%`, `cand Q3 4.2516 ms >= base Q1 3.7962 ms` — IQRs overlap; not applied) |
| `H3-carveInSet-empty-fast-exit` | Fast-path in [valley.ts](../../packages/worldgen/src/water/carve/valley.ts) `carveInSet`: when `provinces.length === 0 && !fineGrid`, jump directly to sea-level check / return `base` | PASS (`200/200` dry/sea `Object.is`) | `0.3830 -> 0.0974 ms` (`10000x` empty `CarveSet`) | **KEEP** (`-74.6%`, `3.93×`, `8/8` wins, zero IQR overlap) |

## 3. End-to-End Impact Measured Against `origin/main` (`ca00807fe`)

Same workload across seam-straddling `64 m` boundaries (`ts0 = 10` vs `11`, checksum `sink = 9881200.04722599` identical bit-for-bit):

| Seam-Straddling Operation | Before (`ca00807fe`) | After (`H1 + H3`) | Speedup |
| --- | ---: | ---: | ---: |
| `ground.heightAt` (`2000x`, `great-noon-walk`) | `5.154 ms` (`2.58 µs/q`) | `0.949 ms` (`0.47 µs/q`) | **`5.43×` (`-81.6%`)** |
| `water.waterAt` (`2000x`, `great-noon-walk`) | `3.731 ms` (`1.87 µs/q`) | `1.310 ms` (`0.66 µs/q`) | **`2.85×` (`-64.9%`)** |
| `ground.sweepCapsule` (`400x`, `great-noon-walk`) | `21.421 ms` (`53.6 µs/call`) | `12.796 ms` (`32.0 µs/call`) | **`1.67×` (`-40.3%`)** |
| `ground.heightAt` (`2000x`, `first-light` fine lattice) | `3.846 ms` (`1.92 µs/q`) | `1.347 ms` (`0.67 µs/q`) | **`2.86×` (`-65.0%`)** |

## 4. Files & Checks

- [packages/worldgen/src/water/carve/point-cache.ts](../../packages/worldgen/src/water/carve/point-cache.ts) (`83` LOC `<= 600`)
- [packages/worldgen/src/water/carve/point-cache.test.ts](../../packages/worldgen/src/water/carve/point-cache.test.ts) (`158` LOC `<= 600`)
- [packages/worldgen/src/water/carve/valley.ts](../../packages/worldgen/src/water/carve/valley.ts) (`998` LOC, down from `1009` god-file cap)
- Targeted `@arcward/worldgen` checks (`src/water/carve/` + `src/terrain/`): `tsc --noEmit`, `biome check .` (`606` files), `16/16` Vitest files / `76/76` tests in `6.36 s` (`point-cache.test.ts` `3/3` in `100 ms`; `wasm-scalar.test.ts` `sweepCapsule` `0.331 ms -> 0.228 ms`), `20/20` repo checks passed.
- Part-1 off-GPU check (`0ad883576`): `TURBO_FORCE=true pnpm check --strict --browser=none` passed in `70 s` (`20/20` repo checks, `14/14` uncached Turbo tasks, `bundle-budget: passed`).
- Real Chromium `water/carve/perf.browser.test.ts` (`1/1` in `292 ms`, `runner 1.00`):
  - `small`: `waterAt = 0.511 µs` (`budget 2 µs`), `carved L0 tile = 0.612 ms` (`budget 4 ms`), `prep = 17.0 ms`
  - `bishop`: `waterAt = 0.466 µs` (`budget 2 µs`), `carved L0 tile = 0.527 ms` (`budget 4 ms`), `prep = 4.0 ms`
  - `great`: `waterAt = 0.537 µs` (`budget 2 µs`), `carved L0 tile = 0.487 ms` (`budget 4 ms`), `prep = 3.0 ms`
- Final Part-2 `[chromium-slot]` full uncached `pnpm check --strict` receipt recorded on the PR head before Ready.
