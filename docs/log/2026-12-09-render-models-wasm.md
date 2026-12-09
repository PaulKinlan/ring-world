# 2026-12-09 — `render/models` Synchronous Zero-Import WAT/WASM Cull & Pack Kernel (`#1876`)

- **Tool / Model:** `antigravity` (`gemini-flash-next`)
- **Issue:** `#1876` (requested in `#4342`)
- **Branch:** `antigravity/perf-models-cull-pack-wasm`

## What Was Done

1. **Added [cull-pack-kernel.wat](../../packages/render/src/models/wasm/cull-pack-kernel.wat) (`1,863 B <= 4,096 B`, zero imports, 27 fixed linear-memory pages):**
   - `pass1_cull_count`: runs per-instance validation (`modelIndex`, `fade`, `radius`, finite `(x, y, z)`, `scale`), sphere projection + `pickLod` with IEEE-754 `f64` bit-split `$log2` (`< 1e-11` error across cross-fade octave bands), 4-plane + near camera frustum sphere culling, `(model, lod, class)` bucket counting (`memory.fill` zeroing + integer indexing), unknown-radius `missingFlags[256]` reporting, and prefix sums (`bucketStart` & `bucketFill`).
   - `pass2_pack`: computes `ditherKeepRange(true/false, w, fade)` and packs dominant + cross-fade secondary instance copies directly into `staging` via `memory.copy` + `f32` range stores.
2. **Added WASM build tooling & loader:**
   - [build.ts](../../packages/render/src/models/wasm/build.ts), [cull-pack-kernel.wasm](../../packages/render/src/models/wasm/cull-pack-kernel.wasm), [bytes.ts](../../packages/render/src/models/wasm/bytes.ts) (`--check` verified).
   - [wasm.ts](../../packages/render/src/models/wasm.ts): synchronous zero-import `new WebAssembly.Module` loader with pre-cached `Int32Array` / `Uint8Array` / `Uint32Array` / `Float32Array` views over WASM memory (zero per-frame allocations) and CSP/`workerd`-safe fallback toggle (`setModelsCullPackWasmFallbackForTesting`).
3. **Wired [pass.ts](../../packages/render/src/models/pass.ts) (`ModelPass.#prepareWasm` / `#prepareTs`):**
   - Steady-state frames run Pass 1 + prefix sum + Pass 2 inside WASM linear memory and upload directly from `wasm.staging` via `device.queue.writeBuffer` without touching `this.#staging` / per-instance typed scratch arrays in WASM mode.
   - Missing model radii are resolved lazily per model ID (`<= 256`) via `#modelRadius` and synced cleanly per `ModelPass` instance (`#wasmRadii`) so multiple passes remain isolated.
4. **Added [wasm.test.ts](../../packages/render/src/models/wasm.test.ts):**
   - Verifies `.wasm` byte size (`1,863 B <= 4,096 B`), bit-exact `bytes.ts` parity, zero imports, `<= 1e-5` parity across `500` and `4,000` randomized multi-model rotated-view instances, `0` instances, `NaN`/`Inf`/`scale<=0`/`fade<=0`/`modelIndex>=256`, custom thresholds, `band=0`, isolated `ModelPass` caches, `workerd` fallback parity, and Rule-9 `measureBudget` (`2,000` instances).

## Measurements (Node microbench, warm Apple M-series host)

| Instances `N` | TS Fallback (`us`) | WAT/WASM (`us`) | Speedup |
| ---: | ---: | ---: | ---: |
| `500` | `60.96 us` | `5.34 us` | **`11.41x`** |
| `1,000` | `120.85 us` | `10.54 us` | **`11.47x`** |
| `2,000` | `241.20 us` | `20.88 us` | **`11.55x`** |
| `4,000` | `485.44 us` | `41.86 us` | **`11.60x`** |
| `16,384` | `2,039.27 us` | `192.28 us` | **`10.61x`** |

## Verification

- `node packages/render/src/models/wasm/build.ts --check`: PASS (`cull-pack-kernel.wasm: 1863 bytes (<= 4096)`)
- `@arcward/render lint`: `Checked 466 files in 171ms. No fixes applied.`
- `@arcward/render typecheck`: PASS (`0` errors)
- `pnpm --filter @arcward/render exec vitest run --project node`: **`125/125` files (`808/808` tests) PASS** in `4.14s` (`src/models/wasm.test.ts` `4/4` in `150ms`, `measureBudget` `2,000` instances `norm=0.0393ms`, `runnerFactor=2.54`, vs `0.25 ms` real / `2.50 ms` 10x CI limit; `0` raw `performance.now()`)
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm turbo run typecheck lint --affected`: **`4/4` tasks PASS** (`1.228s`)
- `pnpm --filter @arcward/web build`: PASS (`822ms`)
