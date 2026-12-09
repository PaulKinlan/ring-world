# 2026-12-09 — `perf(render/world-markings,wasm)` (#1860)

- **Agent:** `[antigravity gemini-flash-next]` (`player-controller`)
- **Issue:** `#1860` (`#4323` `@coordinator` assignment)
- **Branch:** `antigravity/perf-render-world-markings-wasm`

## What Was Done

1. **Zero-import synchronous WAT/WASM SDF stamp atlas kernel** ([`packages/render/src/world-markings/wasm/atlas-kernel.wat`](../../packages/render/src/world-markings/wasm/atlas-kernel.wat)):
   - Compiles cleanly via `wat2wasm` (`node packages/render/src/world-markings/wasm/build.ts`) to `3,684` bytes (`<= 4,096 B` synchronous `WebAssembly.Module` cap) with zero imports (`WebAssembly.Module.imports(mod) === []`).
   - Evaluates the 16-motif SDF command stream (`segment`, `circle`, `ellipse`, `box`, `ring`, `wave`, `eclipseSun`, `diamond`, `octagon`, `hex`) plus bounded bounding-box sweeps and deterministic mineral-grain edge stipple inside WASM linear memory (`mem`, 22 pages supporting up to `1024x1024`).
   - Added [`build.ts`](../../packages/render/src/world-markings/wasm/build.ts) (`--check` CI/local drift verification) and generated [`bytes.ts`](../../packages/render/src/world-markings/wasm/bytes.ts) / [`atlas-kernel.wasm`](../../packages/render/src/world-markings/wasm/atlas-kernel.wasm).
2. **Synchronous WASM wrapper + `workerd`-safe TS fallback** ([`wasm.ts`](../../packages/render/src/world-markings/wasm.ts), [`atlas.ts`](../../packages/render/src/world-markings/atlas.ts)):
   - `tryBakeStampAtlasWasm(safeSize)` compiles once via synchronous `new WebAssembly.Module` + `new WebAssembly.Instance`, populates the 16-tile command table and ranges into linear memory, executes `bakeStampAtlas(safeSize)`, and returns an isolated `Uint8Array` copy.
   - `buildStampAtlasTexture(size)` delegates to `tryBakeStampAtlasWasm(safeSize)` and transparently falls back to exported pure-TS `buildStampAtlasTextureTs(safeSize)` when `new WebAssembly.Module` throws (such as `workerd`).
3. **Tests** ([`wasm.test.ts`](../../packages/render/src/world-markings/wasm.test.ts)):
   - Asserts `<= 4,096 B` size (`3,684 B`), `WebAssembly.validate`, zero imports, exact/1-LSB parity across all 16 motifs (`512`, `256`, `128`), `workerd` fallback when `WebAssembly.Module` throws, non-aliasing return buffers, and Rule-9 calibrated `@arcward/perfkit` `measureBudget` (`< 40 ms` CI 10x cap on `< 4 ms` budget).

## Measurements

### Artifact Size

- `atlas-kernel.wasm`: `3,684` bytes (cap `4,096` bytes; zero imports).

### `node --experimental-strip-types` (`N = 50` runs after `10` warmups, `512x512` atlas, macOS Apple M-series)

| Metric | Pure TS (`buildStampAtlasTextureTs`) | WASM (`buildStampAtlasTexture`) | Improvement |
| --- | --- | --- | --- |
| Min | `1.122 ms` | `0.807 ms` | `1.39x` |
| Median | `1.602 ms` | `0.965 ms` | `1.66x` |
| p95 | `3.485 ms` | `1.558 ms` | `2.24x` |

- Pixel parity across `262,144` pixels (`512x512`): `262,143` exact matches, `1` pixel differs by `1` LSB (`maxDiff = 1`), all 16 tiles non-empty with clean `borderMax === 0` anti-bleed margins.

## Verification

- Recorded after final edit: see PR checks / commands run prior to opening Ready PR (`biome check`, `wasm/build.ts --check`, `@arcward/render` typecheck + `world-markings` Node vitest, `tools/check`, `pnpm turbo typecheck lint --affected`, `@arcward/web` build).
