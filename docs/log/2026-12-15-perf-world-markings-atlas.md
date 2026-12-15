# perf(render/world-markings): accelerate buildStampAtlasTexture TS fallback + f32x4 SIMD atlas-kernel.wat and cut WASM RAM 22->6 pages

- Issue: #6710 (Refs #5376)
- Role: `[antigravity worker]`
- Branch: `antigravity/perf-world-markings-atlas`

## Plan

1. Benchmark baseline pure-TS vs WASM `buildStampAtlasTexture` across 128, 256, 512 (default `MARKING_ATLAS_SIZE`), and 1024.
2. **ALGO_TS_FIRST:** Optimize `packages/render/src/world-markings/atlas.ts` (hoisted/precomputed geometry invariants, zero inner-loop optional chaining/allocations, tighter math/grain loops) while keeping `atlas.ts <= 733` LOC and preserving parity.
3. **WASM RAM Shrink + Fixed-Width SIMD:** Refactor `packages/render/src/world-markings/wasm/atlas-kernel.wat` + `wasm.ts` to rasterize one `256x256` tile at a time (`tileOut` scratch `64 KiB` at `0x50000..0x5FFFF`) instead of allocating the full `1 MiB` `atlasOut` inside WASM linear memory, shrinking memory from `22` pages (`1.41 MiB`) to `6` pages (`384 KiB`, `-72.7%`), and vectorize tile fill/clear/stipple/SDF inner loops with fixed-width SIMD (`<= 4,096 B`, `0` Relaxed SIMD, `0` imports).
4. Verify `build.ts --check`, `world-markings` unit/browser tests, Stage 1 (`pnpm check --strict --browser=none`), and Stage 2 (`pnpm check --strict` + visual refs).
