# 2026-12-16 — Living-Explore Render WASM Fixed-Width SIMD & Idle Disposal (#6794)

Refs `#5376`, Closes `#6794`.

## What changed

Vectorized all four `render` living-explore WAT kernels with **fixed-width WASM SIMD** (`0` Relaxed SIMD opcodes, `0` imports, `0` `memory.grow`, strictly `<= 4,096 B` each, `0-ULP` bitwise parity) and wired `createWasmIdleController(..., RENDER_WASM_TIER1B_IDLE_MS)` (`2,000 ms`, `.unref()`, `0` `Date.now()`) idle instance disposal across all four wrappers (`576 KiB -> 0 B` while keeping compiled `WebAssembly.Module` objects cached):

1. **`lagoon-shafts` (`lagoon-shafts-kernel.wat` -> `2,548 B <= 4,096 B`, `74` SIMD ops, `3/3` static pages = `192 KiB`):**
   - Added `$hash_bits4` (`i32x4` vectorized 4-salt Murmur hash) used in `$try_cell` (`[jS, jU, rSpan]`) and `evalLagoonAnchors` (`[rSpread, rRipple, rPhase, rSeed]`), plus `v128.store` AoS anchor packing.
   - Vectorized `packLagoonShafts` (`f64x2` `sunStrength` clamp without extract + `f32x4.demote_f64x2_zero` + `3 x v128.store`).
   - Added `disposeLagoonShaftsWasmInstance()` + `getLagoonShaftsWasmMemoryBytesForTest()` (`lagoon-shafts/wasm/index.ts`, `188` LOC) and SIMD + fake-timer `2,000 ms` idle tests (`lagoon-shafts.test.ts`, `284` LOC).
2. **`canopy-spores` (`canopy-spores-kernel.wat` -> `2,902 B <= 4,096 B`, `114` SIMD ops, `2/2` static pages = `128 KiB`):**
   - Added `$hash2u_4` (`i32x4` vectorized multi-seed hash) in `evalCanopySpores` (`[jS, jU]` & `[hLift, hSize, hRot]`) + `v128.store` spore packing.
   - Vectorized `packCanopySpores` 2 spores/iteration (`f64x2` branchless `wrapDeltaS` + `(dU = u - camU)` + `4 x v128.store`).
   - Added `disposeCanopySporesWasmInstance()` + `getCanopySporesWasmMemoryBytesForTest()` (`canopy-spores/wasm/index.ts`, `197` LOC) and SIMD + fake-timer `2,000 ms` idle tests (`canopy-spores.test.ts`, `581` LOC).
3. **`canyon-shimmer` (`canyon-shimmer-kernel.wat` -> `2,542 B <= 4,096 B`, `107` SIMD ops, `2/2` static pages = `128 KiB`):**
   - Added `$hash2u_4` in `prepCanyonCells` (`[jS, jU, sizeHash]`) and `evalCanyonVeils` (`[hPhase, hWarm]`) + `v128.store` veil packing.
   - Vectorized `packCanyonVeils` 2 veils/iteration (`f64x2` branchless `wrapDeltaS` + `(dU = u - camU)` + `4 x v128.store`).
   - Added `disposeCanyonShimmerWasmInstance()` + `getCanyonShimmerWasmMemoryBytesForTest()` (`canyon-shimmer/wasm/index.ts`, `196` LOC) and `canyon-shimmer/wasm/wasm-simd-idle.test.ts` (`65` LOC).
4. **`canyon-swifts` (`canyon-swifts-kernel.wat` -> `1,511 B <= 4,096 B`, `81` SIMD ops, `2/2` static pages = `128 KiB`):**
   - Vectorized `filterAndPackSwifts` record filtering 2-at-a-time (`f64x2` `$floor_mod2` / `$wrap_delta_s2` + `i64x2.bitmask`), paired `$smoothstep2` `[nearFade, farFade]`, and `3 x v128.store` instance packing.
   - Added `disposeCanyonSwiftsWasmInstance()` + `getCanyonSwiftsWasmMemoryBytesForTest()` (`canyon-swifts/wasm/index.ts`, `165` LOC) and SIMD + fake-timer `2,000 ms` idle tests (`canyon-swifts-wasm.test.ts`, `309` LOC).

## Measurements & Verification

- **Artifact & opcode counts (`wasm-objdump -d`, `build.ts --check`):**
  - `lagoon-shafts-kernel.wasm`: `2,280 B` -> `2,548 B` (`<= 4,096 B`), `74` SIMD ops, `0` relaxed, `0` imports, `0` `memory.grow`, `3` static pages (`192 KiB -> 0 B` idle).
  - `canopy-spores-kernel.wasm`: `2,238 B` -> `2,902 B` (`<= 4,096 B`), `114` SIMD ops, `0` relaxed, `0` imports, `0` `memory.grow`, `2` static pages (`128 KiB -> 0 B` idle).
  - `canyon-shimmer-kernel.wasm`: `1,899 B` -> `2,542 B` (`<= 4,096 B`), `107` SIMD ops, `0` relaxed, `0` imports, `0` `memory.grow`, `2` static pages (`128 KiB -> 0 B` idle).
  - `canyon-swifts-kernel.wasm`: `1,059 B` -> `1,511 B` (`<= 4,096 B`), `81` SIMD ops, `0` relaxed, `0` imports, `0` `memory.grow`, `2` static pages (`128 KiB -> 0 B` idle).
  - Combined static memory released after `2,000 ms` idle: **`576 KiB -> 0 B`** (`0` extra `WebAssembly.Module` compilations on re-use).
- **Paired microbenchmarks (`origin/main` scalar WASM vs HEAD SIMD WASM, same Node process, median of 101 runs):**
  - `lagoon-shafts` `packLagoonShafts(256->128)`: `0.62 us` -> `0.34 us` (**`1.79x`**).
  - `canopy-spores` `packCanopySpores(256)`: `0.30 us` -> `0.24 us` (**`1.24x`**).
  - `canyon-shimmer` `packCanyonVeils(256)`: `0.31 us` -> `0.25 us` (**`1.27x`**).
  - `canyon-swifts` `filterAndPackSwifts(288->144)`: `9.76 us` -> `8.55 us` (**`1.14x`**).
- **Test budgets (`vitest`, WASM vs retained TS fallback):**
  - `lagoon-shafts`: warm `0.55 us` vs `1.36 us` TS (`2.45x`), cold `8.68 us` vs `41.66 us` TS (`4.80x`).
  - `canopy-spores`: warm `0.57 us` vs `3.31 us` TS (`5.82x`), cold `5.85 us` vs `17.41 us` TS (`2.98x`).
  - `canyon-shimmer`: warm `1.72 us` vs `1.84 us` TS (`1.07x`), cold `4.72 us` vs `13.68 us` TS (`2.90x`).
  - `canyon-swifts`: warm pack `0.01133 ms` vs `0.06862 ms` TS (`6.06x`), pass `0.0113 ms/frame`.
- **Stage-1 Off-GPU Checks:**
  - All 4 `build.ts --check` passed; `biome check` (`17` files clean); `@arcward/render typecheck` passed.
  - `pnpm --filter @arcward/render exec vitest run --project node src/lagoon-shafts/ src/canopy-spores/ src/canyon-shimmer/ src/canyon-swifts/ src/wasm-idle.test.ts` (`10` files, `49` tests passed).
- **Stage-2 Hardware Visual Gate (`apple · metal-3`):**
  - `env -u CI pnpm --filter @arcward/tool-bench test:browser`: **17/17** passed (`23.57 s`; `ref-first-light` `0.02%`, `ref-from-the-ridge` `1.24%`, `ref-high-day` `1.00%`, `ref-into-the-ground` `0.07%`, `ref-into-the-star` `0.17%`, `ref-long-dusk` `0.04%`, `ref-under-the-plate` `0.56%`).
