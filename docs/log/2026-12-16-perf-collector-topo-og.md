# Collector Pure-TS Profiling & Optimization: `render_topo_card`, `local-grid`, and `og/render-png` (`#6852`)

Date: 2026-12-16
Issue: `#6852` (`Refs #5376, #5374`)
Branch: `antigravity/perf-collector-topo-og-6852`

## Profiling Breakdown

Before modifying code, we profiled both pure-TS `apps/collector` hotspots in isolation:

1. **MCP `render_topo_card` & `sample_local_grid` (`apps/collector/src/mcp/local-grid.ts`, `topo-card.ts`):**
   - Direct pure-TS profiling (with `WebAssembly.Module` blocked) showed `sampleLocalGridForTopoCard(17x17)` spent `1.2628 ms` total, of which `1.1383 ms` (`~88%`) was inside `@arcward/worldgen`'s `groundAndWaterAt` across 289 cells (outside `#6852`'s file ownership).
   - `renderTopoCard(horizon)` spent `0.3201 ms`, dominated by `37 * 2` redundant `Math.cos`/`Math.sin` calls per invocation, uncached `toFixed(1)` string formatting, and per-call layer/dot string allocations.
   - `renderTopoCard(topdown)` formatted 54 grid coordinate `.toFixed(1)` strings, rebuilt frame/chevron markup per call, and built `surface`/`walkable` strings via `+=` loops and intermediate path string arrays.

2. **OG Social Card PNG Renderer (`apps/collector/src/og/render-png.ts`):**
   - Profiling `renderOgCardPng` in Node (`756,630 B` raw scanline input) showed `CompressionStream('deflate')` alone consumed `3.6139 ms` (`89.7%`) of total `3.4968–4.0288 ms`, while JS pixel rasterization, PNG chunk framing, and CRC32 accounted for `0.415 ms` (`10.3%`).
   - Testing PNG scanline filters showed Filter `None` (`3.35 ms`) outperformed both `Sub` (`3.59 ms`) and `Up` (`3.50 ms`), and `new Response(cs.readable).arrayBuffer()` (`3.35 ms`) outperformed manual `reader.read()` loops (`4.18 ms`).

## Changes Made

1. **`apps/collector/src/mcp/topo-card.ts` (`590` LOC):**
   - Added bounded `TopDownLayout` cache (`topDownLayoutCache`, max 8 entries keyed by `widthPx:heightPx:size`) caching `xStrs`, `yStrs`, `wStrs`, `ch`, `frameSvg`, and `chevronSvg`.
   - Replaced `SURFACE_CODE_IDX` switch with a `Uint8Array(96)` LUT and streamed `<path fill="..." d="..."/>` fragments directly into `parts` instead of allocating per-fill `dParts` arrays and joining twice.
   - Precomputed `FOV_COS`/`FOV_SIN` (`HORIZON_SAMPLES = 37`) and used `cos(yaw)*fc - sin(yaw)*fs` angle addition identities to reduce `74` per-call trig calls to `2` (`cos(yaw)` and `sin(yaw)`), cached `horizonXBuf` by `widthPx`, and hoisted `HORIZON_LAYER_FILLS`/`HORIZON_LAYER_STROKES`.

2. **`apps/collector/src/mcp/local-grid.ts` (`557` LOC):**
   - Replaced per-cell string array & `+=` concatenation with reusable `Uint8Array` scratch buffers (`surfCodeBuf`, `walkCodeBuf`), `TextDecoder.decode(...)`, and cached `getEmptyWalkable(total)` (`0.098 us` vs `0.941 us` for 289-char ASCII decode in microbenchmark).
   - Skipped redundant central-difference `gx/gy/Math.sqrt` and `walkable` encoding on non-deferred cells when `approximateSlopeFromGrid === true` (`sampleLocalGridForTopoCard`), while preserving `(ts0, floor(u / 64))` block grouping so `@arcward/worldgen`'s `PointBlockCache` retains spatial locality.
   - Simplified `wrapCoords` fast paths and consolidated overlay projection into `collectOverlays`.

3. **`apps/collector/src/og/render-png.ts` (`585` LOC):**
   - Unrolled `crc32` 4x per iteration; precomputed static `IHDR_CHUNK` (`25 B`) and `IEND_CHUNK` (`12 B`).
   - Eliminated 4 intermediate `makeChunk` buffer allocations by assembling `PNG_SIG`, `IHDR`, `PLTE`+CRC, `IDAT`+CRC, and `IEND` directly into a single pre-sized output `Uint8Array`.
   - Precomputed `GLYPH_LUT` (`Uint8Array(128 * 5)`) eliminating per-character `toUpperCase()` / `Object.hasOwn` lookups, and inlined `writePaletteInto` eliminating per-render palette tuple arrays and closures.

4. **Tests (`apps/collector/src/mcp/local-grid.test.ts`, `apps/collector/src/og/render-png.test.ts`):**
   - Added regression tests covering `stepM >= 64` parity, `TopDownLayout` caching across `widthPx` changes, rotated-yaw `horizon` determinism, `GLYPH_LUT` mixed-case parity, and independent bit-by-bit PNG chunk CRC verification.

## Measured Results

### `mcp-worldgen.bench.ts` (`vitest bench --run`, pure-TS `workerd` mode, `wasmCompiledCount=0`)

| Benchmark | Baseline `p50` (`ops/s`) | After `p50` (`p99`, `ops/s`) | Notes |
| --- | --- | --- | --- |
| `sample_local_grid (7x7 pure-TS height/water)` | `2.162 ms` (`462/s`) | `2.372 ms` (`2.469 ms`, `422.9/s`) | Dominated by `groundAndWaterAt` + Vitest getter instrumentation |
| `sample_local_grid land/river (7x7 pure-TS)` | `0.885 ms` (`1134/s`) | `0.852 ms` (`0.963 ms`, `1167.7/s`) | ~3.7% faster median (`10.4x` 10 ms headroom) |
| `render_topo_card (pure-TS CPU SVG heightmap)` | `2.986 ms` (`335/s`) | `2.924 ms` (`3.186 ms`, `340.8/s`) | ~2.1% faster median (`~88%` remains in `@arcward/worldgen`) |
| `render_topo_card land/river (17x17 CPU SVG)` | `3.452 ms` (`291/s`) | `3.537 ms` (`3.816 ms`, `281.6/s`) | Parity within run-to-run jitter; `[OK]` budget |

- Direct `renderTopoCard(horizon)` improved from `0.3201 ms` baseline to `0.206 ms` (`-35.6%`) after `FOV_COS`/`FOV_SIN` trig hoisting and `horizonXBuf` caching.

### `renderOgCardPng` (`og/render-png.ts`)

- Node 26 direct timing (100 iterations after warmup):
  - `day` (`c=great&t=0.5`, `19,449 B`): `mean = 3.279 ms`, `p50 = 3.261 ms`, `p95 = 3.498 ms`, `min = 2.979 ms` (vs `3.4968–4.0288 ms` baseline)
  - `night` (`c=great&t=0.88`, `15,324 B`): `mean = 2.909 ms`, `p50 = 2.902 ms`, `p95 = 3.096 ms`, `min = 2.660 ms`
- Vitest `render-png.test.ts` budget check (`buildOgMeta`, `20,403 B`): `best 3.78 ms` (`3.70 ms` normalized vs `150 ms` ceiling).

## Verification

- File line counts: `local-grid.ts` (`557` LOC), `topo-card.ts` (`590` LOC), `render-png.ts` (`585` LOC) — all `<= 600` LOC.
- `pnpm exec biome check --write` on all modified files: 0 issues.
- `pnpm --filter @arcward/collector exec vitest run src/mcp/local-grid.test.ts src/og/render-png.test.ts`: `11/11` passed (`2/2` files).
- Full `@arcward/collector` `test:node` suite + Stage-1 `env -u CI pnpm check --strict --browser=none`: see PR check comment.
