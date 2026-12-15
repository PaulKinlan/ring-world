# 2026-12-15 — Route fine 128x128 telescope border carving through `carveTileGridWasm` (`#6393`)

- **Tool:** `[antigravity worldgen-terrain]`
- **Branch:** `antigravity/perf-6393-telescope-fine-carve-wasm`
- **Issue:** `Closes #6393`

## Baseline & Work In Progress

- Investigating `telescopeView` fine border carving (`view-carve.ts`) and `telescope(view+patch)` (`5.838 ms` WASM mean in `life.bench.ts`; `closeView` `2.86 ms` in `wasm.test.ts`).
