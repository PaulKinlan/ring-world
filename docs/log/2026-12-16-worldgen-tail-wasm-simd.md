# 2026-12-16 — Fixed-width SIMD & idle disposal for worldgen tail WAT kernels (`#6798`)

- **Issue:** `#6798` (Refs `#5376`)
- **Branch:** `antigravity/worldgen-tail-wasm-simd-1`
- **Base commit:** `9f9fe3f9e` (`origin/main`)

## What changed

1. **`packages/worldgen/src/fauna/wasm/*` (`fauna-place-kernel.wat` -> `3,408 B <= 4,096 B`):**
   - Added 4-lane `i32x4` `$hash_y_x4` corner hashing (`hx0/hx1 x fyI/y1I`), `f64x2` `$fade_x2`, vectorized `(d00, d01)` / `(d10, d11)` / `(a, b)` gradient dot products & bilinear interpolation in `$accumOctavesPts`, and `f64x2` Voronoi `(ddx, ddy)` / `d2` evaluation in `$evalProvinceBlendPt` (`80` fixed-width SIMD ops, `0` Relaxed SIMD, static `1/1` page, `0` `memory.grow`; keeps the single `@arcward/detmath` `env.dsin` WASM-to-WASM import for full-range terrace `dsin` parity like `terrain-kernel.wat` and `features-*-kernel.wat`).
   - Wired `createWasmIdleController` (`1,000 ms`, `.unref?.()`, `0` `Date.now()`) + `disposeFaunaWasmInstance()` + `getFaunaWasmModule()` in `runtime.ts` (`525/600` LOC), releasing `64 KiB -> 0 B` idle while keeping the compiled `WebAssembly.Module` cached.
2. **`packages/worldgen/src/models/wasm/*` (`sites-kernel.wat` -> `3,479 B <= 4,096 B`):**
   - Added 4-lane `i32x4` `$hash3_x4` (computing `(a, b, a2, b2)` layout hashes in one call), `f64x2` `(dS, dU)` offset & `spacing_loop` distance checks in `$append_cell_candidates`, and `f64x2` Voronoi cell jitter/distance evaluation in `$dominant_province_cell` (`80` fixed-width SIMD ops, `0` Relaxed SIMD, `0` imports, static `1/1` page, `0` `memory.grow`).
   - Wired `createWasmIdleController` (`1,000 ms`, `.unref?.()`, `0` `Date.now()`) + `disposeSitesWasmInstance()` in `runtime.ts` (`392/600` LOC).
3. **`packages/worldgen/src/lore/wasm/*` (`glyphs-kernel.wat` -> `3,100 B <= 4,096 B`):**
   - Added `f64x2 -> i32x4` `$quant_i2` quantization and `f64x2` line-length calculation in `$push_line`/`$push_arc`/`$push_dot`, `i64x2.eq` + `i64x2.all_true` signature-pair dedup comparison in `$sort_and_check_dup`, and `v128.load`/`v128.store` stroke copying in `$commit_glyph` (`49` fixed-width SIMD ops, `0` Relaxed SIMD, `0` imports, static `1/1` page, `0` `memory.grow`).
   - Split `cachedModule` from `cachedRuntime` and wired `createWasmIdleController` (`1,000 ms`, `.unref?.()`, `0` `Date.now()`) + `disposeLoreGlyphsWasmInstance()` + `getLoreGlyphsWasmModule()` in `runtime.ts` (`288/600` LOC).
4. **`packages/worldgen/src/context/wasm/*` (`context-kernel.wat` -> `3,999 B <= 4,096 B`):**
   - Vectorized `$fade_x2` (`f64x2`), `$grad_dot` (`v128.load` on 16-byte-aligned interleaved `GXY` `(GX, GY)` pairs + `f64x2.mul`), `(d0, d1)` / `(a, b)` bilinear lerp in `$eval_builder_raw_core`, `f64x2` Voronoi cell jitter/distance evaluation in `$sample_province_core`, and `v128.store` `(amp, ridge)` accumulation in `$norm_loop` (`60` fixed-width SIMD ops, `0` Relaxed SIMD, `0` imports, static `1/1` page, `0` `memory.grow`).
   - Wired `createWasmIdleController` (`1,000 ms`, `.unref?.()`, `0` `Date.now()`) + `disposeContextWasmInstance()` in `runtime.ts` (`405/600` LOC).

## Measurements (`@arcward/perfkit` `measureBudget`, Node)

| Kernel | Before size -> After size | SIMD ops (`v128` / `relaxed`) | Before WASM | After WASM (vs TS) | Idle linear RAM |
| --- | --- | --- | --- | --- | --- |
| `fauna-place-kernel.wasm` | `3,165 B` -> **`3,408 B`** | `80` / `0` | `0.0623 ms` (`placeFaunaCell`, `1.26x`) | **`0.0488 ms`** (**`1.65x`**) | `64 KiB -> 0 B` |
| `sites-kernel.wasm` | `3,130 B` -> **`3,479 B`** | `80` / `0` | `0.0815 ms` (`batch 1024`, `8.07x`) / `4.8694 ms` (`64x L7`, `1.28x`) | **`0.0735 ms`** (**`10.71x`**) / **`4.9964 ms`** (**`1.23x`**) | `64 KiB -> 0 B` |
| `glyphs-kernel.wasm` | `2,992 B` -> **`3,100 B`** | `49` / `0` | `7.57 µs` (`24 glyphs`, `7.24x`) | **`8.52–9.26 µs`** (**`5.30–5.34x`**) | `64 KiB -> 0 B` |
| `context-kernel.wasm` | `3,889 B` -> **`3,999 B`** | `60` / `0` | `0.0770 ms` (`ringContext`, `5.86x`) / `0.0310 ms` (`batch 1024`, `10.67x`) | **`0.0678–0.0807 ms`** (**`5.69x`**) / **`0.0341–0.0389 ms`** (**`8.28–11.01x`**) | `64 KiB -> 0 B` |

- Total idle WASM linear memory released across the 4 kernels: **`256 KiB -> 0 B`** (`4` × `1` static 64 KiB page) while keeping compiled `WebAssembly.Module` objects cached.

## Stage-1 Verification (`0` Chromium)
- `node packages/worldgen/src/{fauna,models,lore,context}/wasm/build.ts --check` — all 4 PASS (`3,408 B`, `3,479 B`, `3,100 B`, `3,999 B`, all `<= 4,096 B`)
- `pnpm exec biome check packages/worldgen/src/{fauna,models,lore,context}/wasm/` — 16 files clean
- `pnpm --filter @arcward/worldgen exec vitest run src/wasm-idle.test.ts src/fauna/wasm/wasm.test.ts src/models/wasm/wasm.test.ts src/lore/wasm/wasm.test.ts src/context/wasm/wasm.test.ts` — **5/5 files, 22/22 tests PASS** (bit-for-bit parity + fake-timer idle disposal & re-instantiation verified)
- `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict --browser=none` — run on pushed Stage-1 commit.
