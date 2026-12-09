# 2026-12-09 perf(noise,wasm): hand-written WAT/WASM fBM & tile-fill kernel (`Closes #1093`)

- **Agent:** `antigravity gemini-4-neon-xhigh` (`render-terrain`)
- **Decision:** `docs/decisions/2026-12-09-wat-wasm-for-hot-algorithms.md` (accepted by Paul)
- **Prerequisite merged:** PR #1139 (`@arcward/perfkit` workspace `devDependency` for `@arcward/noise`)

## What Was Built

1. **Two compact hand-written WAT/WASM modules (`<= 4,096 B` each for synchronous main-thread compilation, sharing one 3-page `WebAssembly.Memory`):**
   - `packages/noise/wasm/noise-fractal.wat` -> `noise-fractal.wasm` (**`3,451 bytes <= 4,096 B`**):
     - Shared deterministic helpers (`hash_lane`, `to_i32_slow`, exact IEEE-754 `wrap` matching `@arcward/detmath` `floorMod` across all finite `f64` values up to `1e308`, 256-slot direct-mapped seed cache `setup_octaves`).
     - Fully-inlined scalar-register `eval_fractal` and `eval_batch` kernels with native `i32.rotl` xxHash32, inline `[-2^31, 2^31)` `ToInt32` fast path, inline `wrap` fast path, and hoisted `iy0 * P3` / `iy1 * P3`.
   - `packages/noise/wasm/noise-tile.wat` -> `noise-tile.wasm` (**`1,986 bytes <= 4,096 B`**):
     - Imports shared `mem` + cold helpers from `noise-fractal.wasm` (zero code duplication).
     - **Octave-outer, column-hoisted, row-coherent SIMD (`i32x4` + `f64x2`) `fill_tile` kernel:**
       - Wraps `x` only `width` times and `y` only `height` times per tile (not `width * height`).
       - Hoists `floor(x)`, `tx`, `sx`, `fade(tx)`, and `hash_lane(h0, x0/x1)` once per octave across all rows.
       - Caches 64-byte-per-column SIMD gradient lanes (`[gx00*tx, gx01*tx]`, `[gy00, gy01]`, `[gx10*sx, gx11*sx]`, `[gy10, gy11]`) across consecutive rows sharing `(fy, y1)` and consecutive columns sharing `(hx0, hx1)`, reducing hot inner-loop work to 4 `v128.load`s + 7 `f64x2` ops + 1 scalar lerp while preserving the exact IEEE-754 non-FMA operation order.
       - Handles a full `65 × 65 = 4,225`-sample terrain tile in a single WASM call (`TILE_OUT_CAP = 8,192`) and chunks larger/wider tiles with exact `(ix_off + ix) * dx` / `(iy_off + iy) * dy` arithmetic.
2. **Build & Check Pipeline (`packages/noise/wasm/build.ts`):**
   - Mirrors `packages/detmath/wasm/build.ts`: compiles `wasm/*.wat` via `wat2wasm`, enforces `WebAssembly.validate` and `<= 4,096 B`, writes `wasm/*.wasm` and `src/wasm/bytes.ts`, and supports `pnpm --filter @arcward/noise wasm:check` (`--check`).
3. **Lazy Synchronous Runtime & Automatic `workerd` TS Fallback (`packages/noise/src/wasm/runtime.ts`):**
   - Additive opt-in exports in `packages/noise/src/index.ts`: `fbm2Tile`, `ridged2Tile`, `fbm2Batch`, `ridged2Batch`, `fbm2Wasm`, `ridged2Wasm`, `getNoiseFractalWasmBytes`, `getNoiseTileWasmBytes`, `getNoiseWasmModules`, `seedNoiseWasmModules`, `isNoiseWasmAvailable`, `NoiseWasmModules`.
   - Populates interleaved `GXY[256]` once from `lattice.ts`'s `GX`/`GY` at instantiation.
   - Catches dynamic `new WebAssembly.Module(bytes)` failures once (e.g. Cloudflare `workerd` in `apps/collector` or strict CSP) and falls back seamlessly to bit-identical TypeScript `fbm2` / `ridged2`.
   - Existing `fbm2`, `ridged2`, `warp2`, `gradient2`, `gradient2d`, `value2` remain untouched (so `golden/noise.json` is completely unchanged).

## Measurements (Apple M4 Pro, Node v25.3.0 / Chromium, `runnerFactor = 1.00`)

### Raw V8 Benchmark (`pnpm --filter @arcward/noise bench` & head-to-head script, best of 5–7 runs)

| Workload | TypeScript baseline | WAT/WASM | Speedup |
| --- | ---: | ---: | ---: |
| **`fbm2Tile` 65×65 (8 oct)** | `58.1 ns/sample` (`0.245 ms/tile`) | **`16.0 ns/sample` (`0.068 ms/tile`)** | **`3.63×`** |
| **`ridged2Tile` 65×65 (8 oct)** | `74.7 ns/sample` (`0.315 ms/tile`) | **`19.0 ns/sample` (`0.080 ms/tile`)** | **`3.94×`** |
| **`fbm2Tile` 65×65 (12 oct)** | `78.4 ns/sample` (`0.331 ms/tile`) | **`30.5 ns/sample` (`0.129 ms/tile`)** | **`2.57×`** |
| **`ridged2Batch` 4096 (8 oct)** | `84.1 ns/sample` | **`59.3 ns/sample`** | **`1.42×`** |
| **`fbm2Batch` 4096 (8 oct)** | `59.2 ns/sample` | **`54.6 ns/sample`** | **`1.08×`** |
| **`ridged2Wasm` scalar (8 oct)** | `140.4 ns/sample` | **`94.2 ns/sample`** | **`1.49×`** |
| **`fbm2Wasm` scalar (8 oct)** | `56.1 ns/sample` | `90.4 ns/sample` (JS->WASM call overhead) | `0.62×` (TS `fbm2` stays default) |

### `@arcward/perfkit` `measureBudget` (`normalisedMs`, `runnerFactor = 1.00`)

- **Node (`wasm.test.ts`, 16 × 65×65 8-oct tiles):**
  - `fbm2Tile`: **`0.070 ms/tile`** normalised (`46.98×` vs Vite-transformed TS `3.281 ms/tile`; budget `0.25 ms/tile`).
  - `ridged2Tile`: **`0.083 ms/tile`** normalised (`40.72×` vs Vite-transformed TS `3.376 ms/tile`; budget `0.25 ms/tile`).
- **Chromium (`wasm.browser.test.ts`, 16 × 65×65 8-oct tiles):**
  - `fbm2Tile`: **`0.071 ms/tile`** normalised (best `0.071 ms/tile`, `factor 1.00`, budget `0.25 ms/tile`).

## Verification

- `pnpm --filter @arcward/noise wasm:check`: **PASS** (`noise-fractal.wasm` `3,451 B <= 4,096 B`; `noise-tile.wasm` `1,986 B <= 4,096 B`).
- `pnpm --filter @arcward/noise exec vitest run --project node`: **4/4 files, 47/47 tests PASS** (`1.32 s`; 0 bit diffs across 40,320+ scalar edge/seam/NaN/Inf/2^60/1e25 cases, 420 seed-cache eviction seeds, 65×65 / 100×96 / 8300×2 tiles, 5000-point forward-overlapping batches, and `workerd` fallback).
- `pnpm --filter @arcward/noise exec vitest run --project chromium-isolated`: **2/2 files, 4/4 tests PASS** (`1.11 s`; sync main-thread compilation + bit-exact parity + `measureBudget`).
- `pnpm --filter @arcward/noise typecheck`: **PASS**.
- `pnpm --filter @arcward/noise lint`: **PASS** (`0` errors).
- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions`).
- `git grep "performance.now" packages/noise/src/**/*.test.ts`: **0 matches**.
- `pnpm turbo run typecheck lint --affected` and `pnpm --filter @arcward/web build`: **PASS**.
