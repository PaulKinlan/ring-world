# telescopeView & telescopePatch zero-import WAT/WASM kernels (`Closes #5268`)

- **Date:** 2026-12-11
- **Tool / Model:** Antigravity (`@render-trees`)
- **Branch:** `antigravity/perf-5268-telescope-wasm`
- **Issue:** `#5268`

## Problem

`telescopeView` (`packages/worldgen/src/telescope/view.ts`, live Arch Telescope worker path from `#5263`) and `telescopePatch` (`packages/worldgen/src/telescope/patch.ts`, budget `6 ms`) spent `14–105 ms` per view in pure TypeScript pixel synthesis loops, `16.9k–66.5k` per-sample scalar boundary crossings into `evalBaseHeightNormalised`, and `carvePoint` single-block (`64 m`) cache thrashing on close carved views.

## What changed

All changes are confined strictly to `packages/worldgen/src/telescope/**`:

1. **`packages/worldgen/src/telescope/wasm/telescope-base-kernel.wat` (`3,656 B <= 4,096 B`, `0` imports, `5` static pages = `320 KiB`):**
   - Evaluates separable uncarved `ring-v1` base heights in strips of up to `258 × 8` (`2,064` samples per call) directly in linear memory (`evalBaseStrip`), reusing cached `colSNorm`/`colXB`/`colXL`, `accumOctaves` register-cached gradient spans, and 9-cell `(ix, iy)` province blending.
   - Preserves `0-ULP` zero-import parity on terraced provinces via a two-phase strip protocol: octave-0 `baseH` + active `(idx, step, weight)` items run through `@arcward/detmath`'s `dsin` in JS only on terraced pixels, while non-terraced pixels continue directly `0..octaveEnd` and terraced pixels finish `1..octaveEnd` in `finishTerracedRest`.
2. **`packages/worldgen/src/telescope/wasm/telescope-compose-kernel.wat` (`1,858 B <= 4,096 B`, `0` imports, `2` static pages = `128 KiB`):**
   - Processes 16-row (`NODE_STEP = 16`, up to `256` cols) chunks in one linear pass (`composeStrip`): finite-difference slopes + `classifyMaterialAtSnowLine` (or `IN_RAW_MAT` for carved tiles / custom generators), `water` kind cleanup (`groundwater -> none`, `none && mat==water -> sea`), bilinear node wetness -> `cover`, 3-channel bilinear province RGB offset blending -> RGBA8 `albedo`, bilinear `cloud` pack, `f32` height output, and `[minH, maxH]` reduction; plus `fillCloudStrip` for cached `telescopePatch` updates.
3. **`packages/worldgen/src/telescope/wasm/{build.ts,bytes.ts,runtime.ts,wasm.test.ts}`:**
   - Deterministic `wat2wasm` build/verification script (`<= 4,096 B`, `0` imports), base64 decoder & runtime with `setForceTelescopeWasmFallback(true)` / graceful pure-TS fallback, and `0-ULP` parity + Rule-9 `measureBudget` tests.
4. **`packages/worldgen/src/telescope/{view.ts,patch.ts}`:**
   - Wired `fillTelescopeBaseHeightsWasm`, `composeTelescopeWasm`, and `fillTelescopeCloudWasm` with reusable scratch buffers and single-region `gatherRegion` + `carveInSet` on close carved views (`fine = true`).

## Measurements (Node `v25.3.0`, Apple M4 Pro, `@arcward/perfkit` `measureBudget`)

| Target | Before (`origin/main@c6b9f852f`) | After (`telescope/wasm`) | Result |
| --- | ---: | ---: | --- |
| `telescopeView` `tuned 500k` (`256×256`, vs pure TS) | `105.21 ms` pure TS (`21.74 ms` warmed baseline) | `4.47 ms` (`3.48 ms` norm) | **`23.5x`** vs pure TS |
| `telescopeView` `great 40M` (`256×256`) | `14.10 ms` med (`73.31 ms` initial) | `1.88 ms` (`measureBudget`) | **`~7.5x–39x`** |
| `telescopeView` `small 2k` (`128×128` carved, vs pure TS) | `75.25 ms` pure TS (`15.96 ms` warmed baseline) | `5.56 ms` (`3.24 ms` best) | **`13.5x`** vs pure TS |
| `telescopePatch` `small 2000 m` (budget `6 ms`) | **`6.22 ms`** (over budget) | **`2.37 ms`** | Under `6 ms` budget (`2.6x`) |
| `telescopePatch` `great 2000 m` (budget `6 ms`) | `4.24 ms` | **`1.63 ms`** | `2.6x` faster |
| `telescopePatch` `orbital 150 m` (budget `6 ms`) | `4.61 ms` | **`2.02 ms`** | `2.3x` faster |
| `telescopePatch` `tuned 500000 m` (budget `6 ms`) | `3.98 ms` (`19.02 ms` uncached) | **`0.45 ms`** | **`8.8x`** (`42x` vs uncached) |
| `telescopePatch` `great 40000000 m` (budget `6 ms`) | `3.29 ms` (`18.63 ms` uncached) | **`0.45 ms`** | **`7.3x`** (`41x` vs uncached) |

## Verification

- `src/telescope/{telescope-view,telescope-patch,wasm/wasm}.test.ts`: `23/23` PASS (`0-ULP` bit-exact height/cover/water/cloud/albedo/minH/maxH parity across all 5 ring presets, terraced + ridged boundaries, `s = 0` wrap, rim edge, close carved rivers/lakes, custom generators, `build.ts --check`, and pure-TS fallback).
- Off-GPU check (`1f26c8a55`): `TURBO_FORCE=true pnpm check --strict --browser=none` passed in `72 s` (`14/14` tasks, `0` cached).
- Full Chromium check (`6dec6c175`): `TURBO_FORCE=true pnpm check --strict` passed in `58 s` (`19/19` repo checks, `@arcward/worldgen` Node `149 passed | 1 skipped (150)` / `832 passed | 1 skipped (833)` + Chromium `22/22` `33/33` in `4.3 s`, `@arcward/sim` `99/100` `782/783`, `@arcward/web` `359/359` `2188/2188`, `@arcward/collector` `54/54` `399/399`, `0` cached).
