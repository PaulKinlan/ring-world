# Session Log: Optimize `clusterPresenceBeacons(256)` Under `0.05 ms` CPU Budget (`Closes #1083`, `Refs #1039`)

- **Tool / Model:** `antigravity` (`gemini-4-neon-xhigh`)
- **Date:** 2026-12-08 (UTC `2026-12-09T05:04Z`)
- **Branch / Issue:** `antigravity/perf-1083-presence-cluster`, `Closes #1083`, `Refs #1039`

## What Was Done

Optimized [`packages/sim/src/presence/cluster.ts`](../../packages/sim/src/presence/cluster.ts) to eliminate per-call allocations, `Math.hypot` C++ variadic overhead, and full-array `Array.prototype.sort` callbacks while preserving exact float64 math, deterministic ranking, and zero external dependencies (Durable Object safe):

1. **Reusable packed SoA scratch + open-addressed hash table:** Replaced per-call `new Map<string, MutableGroup>()`, ~96 heap-allocated `MutableGroup` objects, and `nearGroups`/`archGroups`/`mergedArch`/`combined` arrays with reusable `PACKED_ELEMENTS` SoA buffers and an open-addressed string hash table (`''` sentinel, FNV-1a unrolled for short `<= 8` sector names, `O(1)` strided hash for `> 32`-char strings, exact `===` key matching, prototype-pollution safe, dynamically grown on `> 256` heartbeats). Tracked `activeGroupCount` so `finally { resetScratch(); }` wipes every written string/object slot even if a hostile input getter throws mid-aggregation.
2. **Inline activity classification & fast bounded `fastHypot`:** Replaced 256 `Set.has` lookups in `isValidPresenceActivity` with direct 4-way literal `===` matching, and added `fastHypot` (`Math.sqrt(a * a + b * b)` inside `(1e-150, 1e150)`, falling back to `Math.hypot` outside or on non-finite values).
3. **In-place arch sort/merge & bounded `O(N + K log K)` top-K selection:** Replaced `Array.prototype.sort` closure callbacks and `floorMod` inside `wrapPhiRad` with median-of-three inline index quicksort (`sortArchIndices`), direct `absWrappedPhiDiff`, in-place arch merge, and a zero-recursion binary max-heap top-K selector (`selectTopKCombined`), plus inline canonical `RingPos` construction for already-normalised `(sNorm, uNorm)`.
4. **Expanded exact-parity regression coverage:** Added a comprehensive parity & edge-case test in [`packages/sim/src/presence/presence.test.ts`](../../packages/sim/src/presence/presence.test.ts) verifying exact equivalence against a standalone reference implementation across `±pi` seam merges, prototype-pollution sector keys (`__proto__`, `constructor`, `toString`), `> 2^31` counts, `> 32`-char sectors, `> 256` dynamic scratch growth, throwing input getters, and 25 seeded randomized trials. Kept the existing `measureBudget` test untouched.

## Measurements & Verification

- **Baseline (`origin/main@b219dce4`, Apple Silicon Mac, `presence.test.ts` `measureBudget` 80 calls/round):**
  - `clusterPresenceBeacons(256)`: **`0.0251 ms/call`** (`factor 1.00`, CI `#1037` reported **`0.12 ms/call`** vs `0.050 ms` real budget)
- **After optimization (`antigravity/perf-1083-presence-cluster`):**
  - `presence.test.ts` `measureBudget` (`80 calls/round`, `warmups: 0`): **`0.0111–0.0123 ms/call`** (`factor 1.00`, **`> 2.0×` faster** on Apple Silicon, `~4×` under the `0.050 ms` real budget; steady-state 10k-call Node measurement **`0.00932 ms/call`**)
- **Checks:**
  - `pnpm -s biome check packages/sim/` -> `Checked 107 files`, `0` issues
  - `node tools/check/src/cli.ts` -> `repo checks passed: layers, imports, determinism, task files, wgsl`
  - `pnpm -s turbo run typecheck lint --affected` (`@arcward/sim`, `@arcward/web`) -> **`4/4` PASS**
  - `pnpm --filter @arcward/sim exec vitest run --project node src/presence/presence.test.ts` -> **`1/1` (`6/6`) PASS**
  - `pnpm --filter @arcward/sim exec vitest run --project node` -> **`26 passed | 1 skipped (27)`** files, **`235 passed | 1 skipped (236)`** tests (`src/water/capture.test.ts` pre-existing skip)
  - `pnpm --filter @arcward/web build` -> **`✓ built in 409ms`**
