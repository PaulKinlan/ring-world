# 2026-12-09 — `perf(render/waterfalls,wasm)` (#1884)

- **Agent:** `[antigravity gemini-flash-next]` (`player-controller`)
- **Issue:** `#1884` (`#4349` `@coordinator` assignment)
- **Branch:** `antigravity/perf-render-waterfalls-wasm`

## What Was Done

1. **Zero-import synchronous WAT/WASM mist-puff packer kernel** ([`packages/render/src/waterfalls/wasm/mist-kernel.wat`](../../packages/render/src/waterfalls/wasm/mist-kernel.wat)):
   - Compiles via `wat2wasm` (`node packages/render/src/waterfalls/wasm/build.ts`) to `2,494` bytes (`<= 4,096 B` synchronous `WebAssembly.Module` cap) with zero host imports (`WebAssembly.Module.imports(mod) === []`).
   - Runs per-waterfall constant hoisting, inlined `hash01`, zero-division `sin(PI * f)` lifecycle envelope (`$sin_pi_01`), merged `sin`/`cos` range reduction via 3-term Cody-Waite `PI/2` + Estrin polynomials, `|x| < 0.5` polynomial `sincSafe`, cylindrical inner-surface transforms (`writeCylinderCamRelPos`), and packed `Float32Array` output in `4` pages of linear memory.
   - Uses chunked batch resumption (`startVis`, `startPuff` across `128`-waterfall / `4,096`-billboard batches) so arbitrarily large `visible.length` and `maxBillboards` caps execute with zero hardcoded limits.
   - Generated [`bytes.ts`](../../packages/render/src/waterfalls/wasm/bytes.ts) / [`mist-kernel.wasm`](../../packages/render/src/waterfalls/wasm/mist-kernel.wasm) and added [`build.ts`](../../packages/render/src/waterfalls/wasm/build.ts) (`--check`).
2. **Synchronous WASM wrapper + `workerd`-safe TS fallback** ([`wasm.ts`](../../packages/render/src/waterfalls/wasm.ts), [`mist.ts`](../../packages/render/src/waterfalls/mist.ts)):
   - `fillMistBillboardsInto` routes through `tryFillMistBillboardsWasm` when `new WebAssembly.Module` succeeds and seamlessly falls back to exported `fillMistBillboardsIntoTs` when synchronous WASM instantiation fails (`workerd`).
   - `fillMistVolumesInto` stays in pure TS (`0.16 us` median for `<= 8` hero volumes; WASM marshaling was slower at `0.25 us` due to tiny instance count).
3. **Tests** ([`wasm.test.ts`](../../packages/render/src/waterfalls/wasm.test.ts)):
   - Asserts `<= 4,096 B` (`2,494 B`), `WebAssembly.validate`, zero imports, `<= 1e-5` (measured `1.49e-8`) parity across interior falls, `rimCascade`, `dryCascade`, volume crossfades, Great Ring (`R = 1.53e11 m`), non-finite guards, `165`-waterfall batching across caps (`1`, `19`, `768`, `1500`), `workerd` fallback, and Rule-9 `@arcward/perfkit` `measureBudget` (`< 10 ms` CI 10x cap on `< 1.0 ms` budget).

## Measurements

### Artifact Size

- `mist-kernel.wasm`: `2,494` bytes (cap `4,096` bytes; zero imports).

### `node --experimental-strip-types` (`15` rounds × `2,000` calls after `300` warmups, macOS Apple M-series)

| Scenario | Pure TS (`fillMistBillboardsIntoTs`) | WASM (`fillMistBillboardsInto`) | Speedup (median) |
| --- | --- | --- | --- |
| `64` waterfalls -> `623` billboards | `21.32 us` min / `26.21 us` med | `13.28 us` min / `14.51 us` med | `1.81x` |
| `16` waterfalls -> `156` billboards | `4.81 us` min / `5.17 us` med | `3.42 us` min / `4.03 us` med | `1.28x` |

- Max float delta across all `623 × 12 = 7,476` floats: `1.4901161193847656e-8` (1 `Float32` ULP).

## Verification

- Verified cleanly on final commit via `biome check`, `wasm/build.ts --check`, `@arcward/render` typecheck + `src/waterfalls/` Node vitest (`6/6`, `28/28`), `tools/check`, `pnpm turbo typecheck lint --affected`, and `@arcward/web build`.
