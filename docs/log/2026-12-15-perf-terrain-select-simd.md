# perf(render/terrain): vectorize CDLOD select-kernel.wat with fixed-width SIMD and shrink 11-page RAM footprint

- Issue: #6725 (Refs #5376)
- Role: `[antigravity worker]`
- Branch: `antigravity/perf-terrain-select-simd`

## Plan

1. Benchmark baseline pure-TS vs WASM `selectTilesInto` across standard 1440p camera, high-altitude wide view, cap-throttled (`maxTiles=256/512`), and curved-ring scenarios.
2. **ALGO_TS_FIRST:** Optimize `select.ts` pure-TS path (`selectTilesIntoTs` / `tileIntersectsFrustum`) invariants & hot loops cleanly while preserving `select.ts <= 922` LOC.
3. **Fixed-Width WASM SIMD + RAM Shrink (`<= 4,096 B`, `0` Relaxed SIMD, `0` imports):**
   - Vectorize `$tile_intersects_frustum` (paired `f64x2` corner/plane dot tests & sagitta bounds) and `bcValid` clear (`memory.fill` / `v128`) in `packages/render/src/terrain/wasm/select-kernel.wat`.
   - Audit max tile capacity (`maxTiles <= 2048` or compact output stride) and shrink `(memory (export "memory") 11 11)` (`704 KiB`) down to `<= 4–5` pages while cleanly falling back to TS on overflow (`status = 2`).
4. Verify Stage 1 (`terrain/wasm/build.ts --check`, `select.test.ts`, `wasm.test.ts`, `curvature-cdlod.test.ts`, `pnpm check --strict --browser=none`) and Stage 2 (`pnpm check --strict` + `17/17` metal-3 visual refs).
