# 2026-12-15 — Vectorize sky `overview-kernel.wat` with `f64x2` / `i16x8` `v128` SIMD (`Closes #6402`)

- **Branch:** `antigravity/perf-6402-sky-overview-v128` (`origin/main@3b615ce4b`)
- **Author:** `[antigravity render-taa]`
- **Files owned:** `packages/render/src/sky/wasm/**`, `packages/render/src/sky/wasm.test.ts`, `docs/log/2026-12-15-perf-6402-sky-overview-v128.md`

## Changes

- Vectorized `packages/render/src/sky/wasm/overview-kernel.wat` (rebuilt `overview-kernel.wasm` = **`4,052 B <= 4,096 B`**, 0 imports, 512-page bounded memory, `build.ts --check` passing):
  1. Extracted `$cellCoeffs` (`(a, b-a, c-a, a-b-c+d)`) and vectorized `$accumFbmRow` across `(col, col+1)` texel pairs using `f64x2` `v128` SIMD, `i32x4.trunc_sat_f64x2_s_zero` lane extraction, same-cell register caching, boundary-crossing fallback, and scalar odd-width tail.
  2. Vectorized `genOverviewRows` `colLoop` with `f64x2` helpers (`$clamp01_2`, `$lerp2`, `$smoothstep2`, `$roundByte2`), `i64x2.bitmask` fast-path for matched ocean/land pairs, single-lane splat fallback for mixed coastline transitions / odd tails, and `f32x4.demote_f64x2_zero` height demotion.
  3. Vectorized `buildMipLevel` across 2 output RGBA8 pixels (`x, x+1`) at a time via `i16x8.extend_{low,high}_i8x16_u`, `i8x16.shuffle`, `i16x8.shr_u`, and `i8x16.narrow_i16x8_u` inside `[0, simdEndX)` (`x < min(nw - 1, (pw - 2) >> 1)`), falling back to the scalar SWAR loop for wrap/odd tails.
- Updated `packages/render/src/sky/wasm.test.ts` with `f64x2.` / `i16x8.` / `v128.` WAT assertions and odd/boundary width bit-exact parity checks (`width = 1, 2, 3, 5, 7, 17, 65, 257` for `generateStandInOverview` and `width = 1..7, 137` for `buildAlbedoMipLevels`).

## Measurements

### Paired Node BAAB WASM Kernel (`origin/main@3b615ce4b` `2,949 B` vs `4,052 B` `v128` SIMD)

| Kernel (`2048x64`) | Before | After (`v128` SIMD) | Speedup |
| --- | --- | --- | --- |
| `genOverviewRows(2048x64)` (direct WASM) | `6.948 ms` | **`3.780 ms`** | **`1.84x` faster** |
| `buildMipLevel` pyramid (`2048x64`, direct WASM) | `96.63 us` | **`15.53 us`** | **`6.22x` faster** |

### Full TS-vs-WASM Wrapper (`2048x64` Node micro-bench + `measureBudget`)

| Helper | TS Reference | Before WASM | After WASM (`v128`) | Speedup vs TS / Before |
| --- | --- | --- | --- | --- |
| `generateStandInOverview(2048x64)` | `13,853 us` | `6,211 us` | **`3,494 us`** (`2.748 ms` norm `measureBudget`) | **`3.97x` vs TS** / **`1.78x` vs Before** |
| `buildAlbedoMipLevels(2048x64)` | `309.5 us` | `118.5 us` | **`39.16 us`** (`0.038 ms` norm `measureBudget`) | **`7.90x` vs TS** / **`3.03x` vs Before** |
| `prepareOverviewBand(2048->512)` | `400.7 us` | `180.6 us` | **`170.7 us`** (`0.180 ms` norm `measureBudget`) | **`2.35x` vs TS** |

## Verification

- `node packages/render/src/sky/wasm/build.ts --check`: `overview-kernel.wasm: 4052 bytes (<= 4096)`.
- `env -u CI pnpm --filter @arcward/render exec vitest run --project node src/sky/`: `13/13` files, `94/94` tests passed (`0-ULP` bit-exact parity).
- Stage 1 `CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict --browser=none`: pending commit.
