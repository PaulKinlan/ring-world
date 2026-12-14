# #6153 `perf(worldgen/telescope)`: Eliminate `16,900`-call `carveInSet` loop & trim node/scratch allocations

- **Issue:** #6153 (`Closes #6153`)
- **Branch:** `antigravity/perf-6153-telescope-fine-view-carve`
- **Status:** In progress (Draft PR lock + baseline profile)

## Baseline Profile (`origin/main@7f6fd6cf7`, Node v25.3.0 / Apple M3 Max)

- `vitest bench src/life/life.bench.ts --run --project "node (bench)"`:
  - `telescope(view+patch) wasm`: `mean = 6.0559 ms` (`p75 = 6.0723 ms`, `p99 = 6.9571 ms`, `7.62x` vs `pure-ts` `46.1356 ms`)
- Vite SSR phase breakdown (`SMALL_SPEC`):
  - `farView24k_small`: `4.757 ms` (`fillTelescopeBaseHeightsWasm` `1.947 ms`, `composeTelescopeWasm` `0.820 ms`, `nodes289` `0.156 ms`)
  - `farPatch24k_small`: `1.228 ms`
  - `fineView4k_small` (`130x130`, `provinces=2`, `segs=[354, 714]`): **`5.918 ms`** total, of which **`16,900` JS `carveInSet` calls = `4.072 ms` (`69%`)**!
  - `fineView4k_amber`: **`4.743 ms`**
  - `finePatch4k_small`: **`1.915 ms`**
