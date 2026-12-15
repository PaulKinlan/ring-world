# 2026-12-15 — Perf: Contracted Junction-Graph A* for `findTransitRoute` (#6630)

- **Issue:** Closes #6630 (Refs #5376)
- **Author:** `[antigravity wave41-builder]`
- **Branch:** `antigravity/perf-transit-contracted-astar`
- **Base commit:** `origin/main@e37f7a85a`

## Summary

Replaced uncontracted full-lattice A* in `packages/worldgen/src/transit/route.ts` with an exact **contracted junction-graph A\*** (`packages/worldgen/src/transit/route-graph.ts` + `route.ts`), cutting worst-case orbital half-ring routing (`transit(route-orbital)`) from **`1,586.83 us` p50 (`3,172.48 us` p95)** down to **`23.08 us` p50 (`29.82 us` p95)** — a **`68.74x` p50 (`106.39x` p95)** pure-TS algorithmic speedup with **0-ULP bit-for-bit parity** against uncontracted A* and `golden/1-dev/transit.json`.

## Root Cause & Algorithmic Design (`ALGO_TS_FIRST`, Design 70)

In `getTransitLayout`, cross-ring vertical feeder connections exist **only** at columns satisfying `col % layout.crossStride === 0`, where `crossStride = max(4, round(cellsS / 16))` on large rings. Consequently:

- Every intermediate column (`col % crossStride !== 0`) has **degree 2** along its single trunk row (strictly a 1-D chain with zero vertical branches).
- Across all ring scales — even an `orbital` ring with `cellsS = 1,024` and `rows = 5` (`5,120` lattice nodes) — there are at most `J = ceil(cellsS / crossStride) <= 17` junction columns (`<= 85` junction nodes total).
- Previously, `findTransitRoute` expanded every intermediate column through the binary heap, allocated a per-call `tryRelax` closure, recomputed `transitSegmentState` (`hash2` + `toUnit` + string comparison) and two `safeHypot` (`dsqrt`) calls on every relaxation, and repeated `stationCache.get(ctx)`, `transitSegmentState`, and `deltaPosS` + `safeHypot` in `buildTransitRoute`.
- In `apps/web/src/transit/boot.ts`, opening or refreshing the Transit panel invokes `findTransitRoute` in a main-thread loop over up to `MAX_UI_STATIONS = 24` destinations, causing `20-38 ms` main-thread frame hitches on orbital rings.

### What Changed

1. **`packages/worldgen/src/transit/route-graph.ts` (new, 403 LOC):**
   - Builds and caches a `WeakMap<TransitLatticeLayout, TransitRouteGraph>` per ring layout, computing `anchorS`/`anchorU` inline with zero per-station `{ absS, u }` heap allocations (0-ULP identical to `stationAnchorSU`).
   - Precomputes row-major trunk base weights (`segDist`, or `1.25 * segDist` if degraded) and `Uint8Array` condition states (`0=intact, 1=degraded, 2=broken`), vertical cross-edge weights/states, pre-packed junction coordinates (`junctionS`/`junctionU`), and per-interval contracted super-edge summaries (`segBaseW[j * rows + r]`, `segBroken[j * rows + r]`) so one cached graph serves both `allowBroken: true` and `allowBroken: false`.
   - Holds a lazy per-graph dense `stations` reference array and lazy immutable `trunkVaultDist` / `crossVaultDist` caches (`-1` sentinel, populated on first traversal of each edge using exact `safeHypot(deltaPosS(prevSt.vaultPos, nextSt.vaultPos, circ), du)`).
   - Exports `buildTransitRoute` using reusable typed scratch buffers to assemble `TransitRoute` / `TransitHop[]` with zero intermediate heap arrays.
2. **`packages/worldgen/src/transit/route.ts` (560 LOC):**
   - Runs A* exclusively on the contracted junction graph (`<= J * rows + 2 <= 87` nodes, including up to 2 extra interior non-junction `start`/`goal` nodes, direct same-interval edges, `J = 1`/`J = 2` wrap-safe directional parent tracking, cached per-query node heuristics, and defensive step bounds on path expansion).
   - Expands the contracted path into full lattice hops/lines/edge slots/state codes and delegates route construction to `buildTransitRoute`.
3. **`packages/worldgen/src/transit/route-parity.test.ts` (new, 486 LOC):**
   - Exhaustive differential verification against an independent uncontracted full-lattice A* reference across all 5 ring presets (`bishop`, `small`, `tuned`, `orbital`, `great`), all 4 conditions (`pristine`, `weathered`, `failing`, `wrecked`), both `allowBroken` modes, all 4 O'Neill cylinder presets (including Option B glass strips), exhaustive all-pairs `J = 2` small rings, uneven final intervals (`cellsS % crossStride !== 0`), extreme circumferences (`1e155`, `1e299`), cold first calls, and an interleaved ABBAABBA 24-station orbital UI burst.

## Design 70 Decision Record (`PURE_TS_WINS` — No WASM Added)

- **Workload shape:** After graph contraction, A* visits at most `~40-87` nodes (`< 5 us`), while the remaining `~18 us` on a 515-hop orbital route is constructing the returned JS `TransitRoute` (`string[]` station IDs + `TransitHop[]` objects), which cannot live in WASM linear memory.
- **Static & amortized gates:**
  - WASM wire bytes added: **`0 B`**
  - WASM cold decode/compile/instantiate: **`0.000 ms`**
  - WASM linear memory pages added: **`0 pages` (`0 KiB`)**
  - Relaxed SIMD opcodes: **`0`**
  - Cold JS graph cache delta on `orbital` (`5,120` nodes): `+0.299 ms` (`0.443 ms` old `anchorCache` -> `0.742 ms` `TransitRouteGraph`), amortized in **`N_amortize = ceil(0.299 / 1.564) = 1` call** (`2.65x` faster even on a single cold orbital route).
  - Net extra GC-reclaimed JS heap residency per `orbital` `RingContext`: `~110 KiB` (`~33 KiB` `great`, `~22 KiB` `tuned`, `~2 KiB` `small`/`bishop`), released automatically via `WeakMap` when the `RingContext` is collected.
- **Verdict:** **`ALGO_TS_FIRST` / `PURE_TS_WINS`** — adding a WAT kernel would add wire bytes, cold compile cost, and JS<->WASM marshaling overhead for zero net gain over the `23.08 us` pure-TS contracted path.

## Measurements

### 1. Official `bench:logic` (`packages/worldgen/src/life/life.bench.ts`)

| Benchmark | Before (`e37f7a85a`) | After (contracted A*) | Speedup | IQR Overlap |
|---|---:|---:|---:|:---:|
| `transit(route-orbital) pure-ts` **p50** | `1,586.83 us` (`1.59 ms`) | **`23.08 us`** (`0.023 ms`) | **`68.74x`** (`-98.55%`) | no (`[21.96, 23.96] us`) |
| `transit(route-orbital) pure-ts` **p95** | `3,172.48 us` (`3.17 ms`) | **`29.82 us`** (`0.030 ms`) | **`106.39x`** (`-99.06%`) | no |
| `transit(route-orbital) pure-ts` **rate** | `~630 ops/s` | **`43,800 ops/s`** | **`69.5x`** | — |

### 2. `packages/worldgen/src/transit/transit.test.ts` (`measureBudget`, budget `1.0 ms`)

| Preset | Before | After | Speedup |
|---|---:|---:|---:|
| `orbital` (`1,024 x 5`, `J = 16`) | `0.7162 ms` | **`0.0199 ms`** | **`36.0x`** |
| `great` (`300 x 5`, `J = 16`) | `0.1682 ms` | **`0.0103 ms`** | **`16.3x`** |
| `tuned` (`200 x 5`, `J = 16`) | `0.0555 ms` | **`0.0115 ms`** | **`4.8x`** |

### 3. Interleaved ABBAABBA Verification (`route-parity.test.ts`)

- **24-station orbital UI burst** (`apps/web/src/transit/boot.ts` `MAX_UI_STATIONS = 24` workload):
  - Uncontracted A* reference (excluding `TransitHop[]` construction): **`8.106 ms`** median
  - Full contracted `findTransitRoute` (including `TransitHop[]` construction): **`0.262 ms`** median (**`30.93x` faster**)
- **Cold cache build (`orbital`, `5,120` nodes):**
  - Previous `anchorCache`: `0.443 ms` median
  - Contracted `TransitRouteGraph`: `0.742 ms` median (`+0.299 ms` one-time cost, amortized on call `N = 1`)

## Verification

### Stage 1 (Off-GPU, `0` Chromium)
- `ARCWARD_NODE_ONLY=1 pnpm --filter @arcward/worldgen exec vitest run src/transit/transit.test.ts src/transit/golden.test.ts src/transit/option-b.test.ts src/transit/route-parity.test.ts`: **4/4 files, 24/24 tests passed** (`golden/1-dev/transit.json` exact bit-for-bit match).
- `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict --browser=none`: **`pnpm check passed on 715e003f6 in 115 s`** (`24/24` repo checks in `5.3 s`, `17/17` affected Turbo tasks incl. `@arcward/worldgen` `180/180` files / `1,014/1,014` tests, `bundle-budget: passed`).

### Stage 2 (On-GPU, Chromium WebGPU)
- Merged latest `origin/main@443424801` -> code commit `6c17d55c2`.
- `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict`: **`pnpm check passed on 6c17d55c2 in 87 s`** (`24/24` repo checks in `4.5 s`, `17/17` affected Turbo tasks, `bundle-budget: passed`, `@arcward/worldgen:test:browser` **`22/22` files / `33/33` tests in `3.9 s`** uncached, `0` reruns, including `src/transit/golden.browser.test.ts` `1/1` in `93 ms`).
