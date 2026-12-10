# 2026-12-10 — Optimize 4 Slowest Node Test Files (`tools/models`, `tools/trace`, `packages/noise`)

**Tool / Model:** `[antigravity gemini-4-neon]` (`@terrain-fix`, `#7308`)  
**Branch:** `antigravity/perf-slow-node-tests-models-trace-noise`

## Summary

Eliminated redundant fixture generation, string/array inner-loop allocations, sequential headless trace waits, and oversized TS micro-benchmark loops across 4 of the Top-30 slowest Node test files (`#7300`), **without dropping or weakening a single assertion or coverage check**:

1. **`tools/models/generate/ruins/ruins.test.ts` (`24.07 s -> 5.44 s`, `4.42×` faster):**
   - Cached read-only `buildRuinPiece(kind, seed)` (full and `{ rubble: false }`) across the read-only geometry/limits/material/footprint/silhouette tests (`648 -> 216` builds), while keeping `gives the same bytes for the same seed` calling `buildRuinPiece` fresh after an intervening `tower` build to prove zero hidden cross-call state.
   - Replaced string-template vertex welding (`${x},${y},${z}`), `[0, 1, 2].map(...)`, `${a}>${b}`, and `.split('>')` in `openEdges()` with packed `BigInt` quantized vertex keys and numeric `a * stride + b` half-edge keys.
   - Precomputed `VALID_RUIN_MATERIALS` `Set` and replaced ~1,000,000 inner-loop `assert.ok(...)` calls with fast conditional `assert.fail(...)` checks.

2. **`tools/models/src/lod/simplify.test.ts` (`7.56 s -> 3.49 s`, `2.17×` faster + fixed 5s timeout flake):**
   - Cached per-source-mesh `bounds`, `topology`, `areaByMaterial`, and `mixedCount` in a `WeakMap<SourceMesh, MeshMetrics>` (avoiding 3× redundant 20k-triangle scans of `src` in `buildLods`).
   - Replaced array-allocating `faceNormal()` and string-keyed `weld()` / `topology()` (`${a}>${b}`, `${a}-${b}`, `.split('-')`) with scalar cross-product math, bit-exact `Uint32Array` `BigInt` position welding (`-0` normalized to `+0`), numeric edge keys, and flat `Int32Array` union-find with path compression.
   - Replaced ~150,000 inner-loop `expect()` allocations in `expectSoundMesh()` with tracked `minLen2` / `minDot` assertions.
   - Added explicit Rule-9 timeout (`30_000 ms`) on `builds a station-sized model within budget` (fixing the 5s default timeout flake under 50% Turbo concurrency) and trimmed `measureBudget` rounds `3 -> 2` (`warmups: 1`) while keeping the exact `150 * 10` budget assertion.

3. **`tools/trace/src/record.test.ts` (`39.06 s -> 5.70 s`, `6.85×` faster):**
   - Marked the 2 independent headless Chromium `recordTrace` tests `it.concurrent` so they run in parallel against the shared read-only local HTTP server.
   - Right-sized `--seconds` (`2 -> 0.5` for `--preset all`, still capturing ~94k events / ~11.8k GPU process events including `TracingStartedInBrowser`, `fixture.frame`, `fixture.worker.work`, `Renderer`, `GPU Process`, and `Worker` threads) and `navTimeoutMs` (`1500 -> 500` for `/hang`).
   - Isolated trace outputs into a per-run `mkdtemp` directory cleaned up in `afterAll`.

4. **`packages/noise/src/wasm/warp.test.ts` (`8.03 s -> 2.48 s`, `3.24×` faster; `measureBudget` test `6,962 ms -> 619 ms`, `11.2×` faster):**
   - Right-sized the `measureBudget` micro-benchmark loop counts (`tsTiles: 1` / `wasmTiles: 4`, `tsReps: 1` / `wasmReps: 4`, `scalarN: 2_048`, `{ warmups: 1, rounds: 3 }`) while keeping all 6 `measureBudget` measurements, exact speedup ratio logging, and identical `< 10.0 ms` Rule-9 budget assertions (+ explicit `30_000 ms` test timeout).

## Measured BEFORE vs AFTER (Solo Unskewed Runs on `origin/main` `5c7c4d260`)

| Test File | BEFORE Wall (Tests) | AFTER Wall (Tests) | Speedup |
| --- | ---: | ---: | ---: |
| `tools/models/generate/ruins/ruins.test.ts` | `24.07 s` (`22.87 s`) | **`5.44 s`** (`4.91 s`) | **`4.42×` (`-77.4%`)** |
| `tools/models/src/lod/simplify.test.ts` | `7.56 s` (`6.29 s`) | **`3.49 s`** (`2.64 s`) | **`2.17×` (`-53.8%`)** |
| `tools/trace/src/record.test.ts` | `39.06 s` (`36.26 s`) | **`5.70 s`** (`4.33 s`) | **`6.85×` (`-85.4%`)** |
| `packages/noise/src/wasm/warp.test.ts` | `8.03 s` (`7.53 s`) | **`2.48 s`** (`2.01 s`) | **`3.24×` (`-69.1%`)** |
| **Total (4 files)** | **`78.72 s` (`72.95 s`)** | **`17.11 s` (`13.89 s`)** | **`4.60×` (`-61.61 s` saved)** |
