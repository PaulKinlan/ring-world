# 2026-12-15 — Vectorize `horizon-kernel.wat` 8-ray `sLoop` with `4 x f64x2` `v128` SIMD (`Closes #6386`)

- **Branch:** `antigravity/perf-6386-horizon-kernel-v128` (base: `origin/main` `874ffe392`)
- **Author:** `[antigravity render-post]`
- **Files owned:** `packages/render/src/ambient/wasm/**`, `docs/log/2026-12-15-perf-6386-horizon-kernel-v128.md`

## Changes

- `packages/render/src/ambient/wasm/index.ts`:
  - Packed `OFFSETS_PTR` step-major (`(s, k)`: 8 `dx` `i32`s then 8 `dy` `i32`s per step = `64 B/step`), matching the single-`sLoop` SIMD kernel, with a `steps > 32` guard before touching fixed `0..2048 B` offset storage.
- `packages/render/src/ambient/wasm/horizon-kernel.wat` (recompiled to `horizon-kernel.wasm` & `bytes.ts`, `1,185 B <= 4,096 B`, 0 imports):
  - Precomputes clamped row byte offsets (`heightsPtr + ((clamp(cy + dy, 0, maxY) * srcW) << 3)`) once per output row in `$yLoop` into unused `[rDistPtr + 512 ..]` scratch.
  - Inside `$xLoop`, marches a single `$sLoop` (`0..steps-1`) across all 8 directions simultaneously using `i32x4` `v128` clamped X addressing, `v128.load64_zero` + `v128.load64_lane 1` height loading, `f64x2` `v128.bitselect` finiteness sanitization, and `4 x f64x2` `maxSlope` accumulation.
  - Evaluates `maxSlope >= 1e8 ? 1 : maxSlope / sqrt(1 + maxSlope^2)` in `4 x f64x2` and reduces all 8 lanes in strictly left-associative `k = 0..7` order into `$occ` for `0-ULP` bit-exact parity with `bakeHorizonOcclusionCpuTs`.

## Measurements

### `vitest bench` (`ambient.horizon 65x65`, `src/geometry-and-atlases.bench.ts`)

| Variant | Before (`874ffe392`) | After (`v128` SIMD) | Speedup |
| --- | --- | --- | --- |
| `ambient.horizon 65x65 (TS)` | `min=0.9744 ms`, `p75=1.2087 ms`, `mean=3.6393 ms` | `min=0.9594 ms`, `p75=1.0552 ms`, `mean=1.2373 ms` | — |
| `ambient.horizon 65x65 (WASM)` | `min=0.3222 ms`, `p75=0.3582 ms`, `mean=0.8953 ms` (`2,788.08 hz`) | `min=0.1210 ms`, `p75=0.1265 ms`, `mean=0.1264 ms` (`7,920.04 hz`, `±0.31% RME`) | `2.83x` on `p75` (`7.08x` on `mean`, `9.79x` vs TS) |

### `horizon.test.ts` (`128x128 u8 bake`, `measureBudget`)

- Before: `[ambient-horizon-wasm] 128x128 u8 bake: wasm=2.275 ms vs ts=5.093 ms (2.24x, norm=1.768 ms, factor=1.32)`
- After: `[ambient-horizon-wasm] 128x128 u8 bake: wasm=0.514 ms vs ts=5.299 ms (10.31x, norm=0.381 ms, factor=1.36)` (`4.43x` faster WASM)

### Verification

- `node packages/render/src/ambient/wasm/build.ts --check`: `1,185 bytes (<= 4096)`, `.wasm` and `bytes.ts` match `horizon-kernel.wat`.
- `pnpm --filter @arcward/render exec vitest run --project node src/ambient/`: `4/4` files (`32/32` tests) passed, including `0-ULP` bit-exact `Buffer.compare === 0` parity across `f32`/`u8`, borders, `NaN`/`±Infinity`/`1e308`/`-1e308`.
