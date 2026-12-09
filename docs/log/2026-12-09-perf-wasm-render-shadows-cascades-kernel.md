# Session log: `shadows` WAT/WASM SIMD cascades & caster culling kernel (`#736`)

- **Tool & model:** `[antigravity hydrogen-l-tf-high]` (`render-terrain`)
- **Date:** 2026-12-09
- **Branch:** `antigravity/perf-wasm-render-shadows-cascades-kernel` (`Refs #736`), from `origin/main` (`03bb9d12`)

## What was done

1. **Zero-import WAT/WASM SIMD kernel ([`cascades-kernel.wat`](../../packages/render/src/shadows/wasm/cascades-kernel.wat), [`build.ts`](../../packages/render/src/shadows/wasm/build.ts), [`bytes.ts`](../../packages/render/src/shadows/wasm/bytes.ts)):**
   - Built `cascades-kernel.wat` compiling via `wat2wasm` to **`4,047 bytes` (`<= 4,096 B`)**, with **`0` external imports**, **`(memory (export "mem") 2 2)`** (`131,072 B` fixed static linear memory, **`0` `memory.grow`**), and verified `build.ts --check`.
   - `computeCascades()`: full IEEE-754 `f64` cascade frustum fitting (`safeHypot3`, Cody-Waite 3-term `$sincos`, `$log2`, `$exp2`, exact 8-entry `2^(r/8)` octave lookup table at bytes `1920..1983` for `0`-ULP `cascadeRadius` parity, `$fmod` grid snapping in `f64` up to `camS = 1e12 m`, and column-major `Float32` `viewProj` + `CascadeFrame` outputs).
   - `cullSpheres()` & `cullAabbs()`: `f64x2` WASM SIMD (`2` cascades in parallel per instruction with `i64x2.bitmask` -> 4-bit cascade mask) handling both `Float32Array` and `Float64Array` packed caster arrays, `NaN`/`+/-Inf`/`-0`/negative-radius/inverted-AABB guards, and configurable `reachM`.

2. **Synchronous `atob`-free runtime & TS fallbacks ([`runtime.ts`](../../packages/render/src/shadows/wasm/runtime.ts), [`cascades.ts`](../../packages/render/src/shadows/cascades.ts), [`casters.ts`](../../packages/render/src/shadows/casters.ts)):**
   - Implemented pure-JS `B64_LUT` decoder, zero-import check, static chunked batching (`SHADOW_WASM_BATCH_MAX = 2048` items per chunk so arbitrarily large caster batches fit cleanly in `2` static pages), and clean `try/catch` TS fallback when `WebAssembly` is missing or blocked.
   - Wired `computeCascades` (`cascades.ts`) with `computeCascadesTs` fallback (`0` steady-state allocations via pre-sliced subarray views).
   - Added zero-allocation `cullShadowCasterSpheres` / `cullShadowCasterSpheresTs` and `cullShadowCasterAabbs` / `cullShadowCasterAabbsTs` (`casters.ts`).

3. **Parity, guard & budget tests ([`wasm.test.ts`](../../packages/render/src/shadows/wasm/wasm.test.ts)):**
   - Verified `.wasm` <= `4,096 B`, `0` imports, `WebAssembly.validate`, `Buffer.compare === 0` vs `bytes.ts`, static `2`-page memory, `WebAssembly === undefined` / throwing `Module` fallback, differential parity across `laptop`/`hero` tiers, extreme sun angles, wrap seams up to `camS = 1e12 m`, `NaN`/`+/-Inf`/`-0`/degenerate inputs, and `0`-diff bitmask parity on `> 2,048` (`2,560`) spheres & AABBs across `Float32Array`/`Float64Array` and `Uint32Array`/`Uint8Array`.

## Measurements (`@arcward/perfkit` `measureBudget`)

| Benchmark | Pure TS | Wasm SIMD | Speedup | Rule-9 budget / 10x CI cap |
| --- | --- | --- | --- | --- |
| `computeCascades` (4 cascades) | `0.605 us` | **`0.292 us`** | **`2.07x`** | `< 20 us` real / `< 200 us` CI |
| `cullShadowCasterSpheres` (`1,024` casters) | `9.86 us` | **`5.38 us`** | **`1.83x`** | `< 50 us` real / `< 500 us` CI |
| `cullShadowCasterAabbs` (`1,024` casters) | `31.16 us` | **`12.16 us`** | **`2.56x`** | `< 50 us` real / `< 500 us` CI |

## Checks verified

- `node packages/render/src/shadows/wasm/build.ts --check` -> `cascades-kernel.wasm: 4047 bytes (<= 4096)` PASS
- `pnpm exec biome check packages/render/src/shadows/cascades.ts packages/render/src/shadows/casters.ts packages/render/src/shadows/wasm/ docs/log/2026-12-09-perf-wasm-render-shadows-cascades-kernel.md` -> PASS
- `pnpm --filter @arcward/render exec tsc --noEmit` -> PASS
- `pnpm --filter @arcward/render exec vitest run --project node src/shadows/` -> **9/9 files, 79/79 tests PASS**
- `node tools/check/src/cli.ts` -> PASS
- `pnpm --filter @arcward/web build` -> PASS (`1434` modules, `1.25s`)
