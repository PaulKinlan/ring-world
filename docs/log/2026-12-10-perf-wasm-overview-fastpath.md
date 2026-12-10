# Log: Accelerate `generateOverview` WAT/WASM kernel (`1.53x–2.29x` vs prior WASM, `11.3x–28.5x` vs TS)

- **Date:** 2026-12-10
- **Author:** `[antigravity auto]` (`worldgen-terrain`)
- **Branch:** `antigravity/perf-wasm-overview-fastpath`
- **Base:** `origin/main` (`0cb9bc813`)

## Problem

Profiling whole-ring cold-boot and class-switch generation (`generateOverview`) across all 5 ring presets on Apple Silicon revealed large per-texel overhead inside `packages/worldgen/src/overview/wasm/overview-kernel.wat` (`2,778 B`), especially on high-`provincePeriodS` rings like `orbital` (`113.2 ns/tex`, `29.68 ms` for `8192×32`) and `great` (`50.3 ns/tex`, `26.39 ms` for `16384×32`):

1. **Duplicate `f64.div` and full 4-corner rehashing in builder fbm2:** Pass 1 and Pass 3 each computed `(xStart + k + 0.5) / widthF` with `f64.div` even on power-of-two widths (`4096`, `8192`, `16384`), and Pass 2 rehashed both `fxI` and `fxI + 1` on every cell transition instead of sliding the right-edge gradients on `fxI == prevFx + 1`.
2. **Per-shift memory copies, repeated `(yP - sy)^2`, and CDF search in Voronoi:** Every horizontal cell step (`95%` of texels on `orbital`) shifted 24 values in linear memory and ran `$pickStyle` loops over `PROV_CDF`, while every texel recomputed `9` `(yP - sy)^2` terms.
3. **Redundant Voronoi work on single-site interior texels (`~75–85%` of the ring):** Every texel executed the 9-cell scan, `f64.sqrt`, weight loop, `invSumW = 1 / sumW`, colour accumulation loop, 3× `$packChannel`, and 4× `i32.store8`, even across wide interior spans certified to belong to a single province style.

*(Note: we also prototyped a single-pass loop fusing all 3 builder octaves with Voronoi, but profiling showed `60+` live `f64` locals exceeded ARM64's 32 FP registers and spilled on every texel (`24.24 ms` vs `17.23 ms` on `great`). Keeping the low-register-pressure 2-stage L1-resident `CHUNK_TEXELS = 2,048` pipeline avoided all FP register spills.)*

## Changes

All edits are strictly scoped to `packages/worldgen/src/overview/wasm/` and `packages/worldgen/src/overview/wasm.test.ts`, preserving **0-ULP bit-exact parity** with `generateOverviewTs` and `overview/golden.test.ts`:

1. **`packages/worldgen/src/overview/wasm/overview-kernel.wat` & `runtime.ts` (`3,301 B <= 4,096 B`, `0` imports, `2` static pages):**
   - **L1-resident chunk size (`CHUNK_TEXELS = 2,048`):** Keeps `SCR_SNORM`, `SCR_X`, `SCR_FBM`, `OUT_HEIGHTS`, and `OUT_ALBEDO` (`64 KiB` working set) inside L1 data cache with zero extra Wasm pages (`128 KiB` total).
   - **Exact power-of-two `invWidthF` multiply + cached `SCR_SNORM`:** Uses bit-exact `f64.mul(..., 1 / width)` for power-of-two widths (`4096`, `8192`, `16384`), falling back to exact `f64.div` for non-power-of-two widths (e.g. `4157`), and caches `sNorm` once for reuse in Voronoi.
   - **Builder fbm2 edge slide + inlined fade & hash lane:** Reuses right-edge gradients `(gx10, gx11, gy10Ty, gy11Sy)` when `fxI == prevFx + 1` (`2x` fewer hashes per transition), inlines quintic fade in `fLp`, and inlines `$hashLane` inside `$hashY`.
   - **Zero-copy 3-column Voronoi ring buffer + `COL_DDY2` + 4 KiB `PROV_STYLE_LUT[4096]`:** Rotates `(slot0, slot1, slot2)` in 3 registers on `ix == prevIx + 1` (zero copy), precomputes `(yP - sy)^2` once per column fill, and replaces the per-site CDF search loop with a single `u8` load from `PROV_STYLE_LUT[h >>> 20]`.
   - **Exact triangle-inequality span skip + zero-`sqrt` single-site `SINGLE_RGBA` emit:** Tracks `(d2Min, d2Second, bestIdx)` without scratch writes; when `gap = d2Second - d2Min - 0.0324 > 0` and `gap^2 > 0.12960001 * d2Min`, certifies `d2Second > (sqrt(d2Min) + 0.18)^2` with zero `sqrt`, emits one pre-packed `u32` RGBA8 pixel via `i32.store` from `SINGLE_RGBA[bestSt * 16 + matId]`, and (when `2 * provincePeriodS < width` and `d2Second - d2Min > (0.18 + 2 * stepX)^2`) certifies the exact triangle-inequality interval `[xP, xP + 0.5*(dSecond - dMin - 0.18) - 1e-7]` so subsequent texels in the same cell skip the 9-site scan completely. Blend-zone texels run the exact row-major `PROV_W` / `PROV_SI` / `invSumW` / `$packChannel` fallback.
   - **Defensive guards:** Clamps `chunkLen` to `[0, 2048]` inside Wasm and verifies distinct `materialIds.water` in `ensureRingTables`.
2. **`packages/worldgen/src/overview/wasm.test.ts`:**
   - Added disk-vs-`bytes.ts` exact equality and zero-imports verification, power-of-two `4096×16` multi-chunk 0-ULP parity across all 5 ring classes alongside non-PoT `4157×15`, and a `materialIds.water` aliasing fallback guard test.

## Measurements

Measured on Apple Silicon (`node v25.3.0`, Vitest Node project, 0-ULP bit-exact vs `generateOverviewTs` and `overview/golden.test.ts`):

| Ring Preset | Dimensions (`texels`) | Prior WASM (`origin/main`) | New WASM (`3,301 B`) | Speedup vs Prior WASM | Speedup vs Pure TS (`measureBudget` 5x) |
| --- | --- | --- | --- | --- | --- |
| **`orbital`** | `8192×32` (`262,144`) | `26.87–29.68 ms` (`113.2 ns/tex`) | **`12.59–13.49 ms`** (`53.0 ns/tex`) | **`2.14x–2.29x`** | **`11.3x–12.7x`** |
| **`small`** | `4096×64` (`262,144`) | `11.19–11.96 ms` (`45.6 ns/tex`) | **`6.42–7.17 ms`** (`31.6 ns/tex`) | **`1.67x–1.80x`** | **`22.0x–24.2x`** |
| **`bishop`** | `4096×64` (`262,144`) | `8.80 ms` (`33.6 ns/tex`) | **`5.40 ms`** (`20.6 ns/tex`) | **`1.63x`** | — |
| **`tuned`** | `8192×64` (`524,288`) | `17.28–18.29 ms` (`34.9 ns/tex`) | **`10.88–11.69 ms`** (`21.5 ns/tex`) | **`1.57x–1.65x`** | **`26.1x–28.5x`** |
| **`great`** | `16384×32` (`524,288`) | `26.39–35.01 ms` (`50.3 ns/tex`) | **`16.61–17.54 ms`** (`34.3 ns/tex`) | **`1.53x–2.04x`** | **`17.8x–19.1x`** |

## Verification

- `node --experimental-strip-types packages/worldgen/src/overview/wasm/build.ts --check` — PASS (`3,301 bytes <= 4,096`, `0` imports)
- `pnpm --filter @arcward/worldgen exec biome check src/overview/` — PASS (`31` files, `0` errors)
- `pnpm --filter @arcward/worldgen typecheck` — PASS
- `pnpm --filter @arcward/worldgen exec vitest run --project node --repeats 5 src/overview/wasm.test.ts` — PASS (`4/4` × `5` repeats)
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/overview/{golden,overview,inland-water,profiles}.test.ts` — PASS (`25/25`, `0` golden drift)
- `pnpm check --browser=none` — PASS on `721d65a36` in `54 s` (`19/19` repo checks incl. `ip-hygiene` + `wasm-budget`; `@arcward/worldgen`, `@arcward/sim`, `@arcward/collector`, `@arcward/web` `14/14` tasks green)
- Full `pnpm check` (uncached `@arcward/worldgen:test:browser` under `[chromium-slot]`): **`pnpm check passed on e541156b5 in 91 s`** (`19/19` repo checks; `@arcward/worldgen:test:browser` **`22/22` files / `33/33` tests** in `3.89 s`, `overview/golden.browser.test.ts` `25 ms`, `0` drift).
