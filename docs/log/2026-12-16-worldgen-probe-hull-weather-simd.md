# 2026-12-16 — Fixed-width SIMD & idle disposal for `features-probe`, `hull`, and `weather/point` WAT kernels (`#6803`)

- **Issue:** `#6803` (Refs `#5376`)
- **Branch:** `antigravity/worldgen-probe-hull-weather-simd-1`
- **Base commit:** `735e46a97` (`origin/main`)

## What changed

1. **`packages/worldgen/src/features/wasm/features-probe-kernel.{wat,wasm}` (`4,040 B -> 4,057 B <= 4,096 B`):**
   - Added `f64x2` `$fade_x2`, `f64x2` gradient dot products `(d00, d01)` / `(d10, d11)` & `(a, b)` bilinear lerp in `$evalFbmSingle`, `f64x2` Voronoi `(ddx, ddy)` / `d2` evaluation in `$evalProvinceBlendAt`, and `v128.store` output writes (`(cs, cu)`, `(dhds, dhdu)`, `(amp, ridgeW)`), factoring `$F2`/`$F05` globals (`55` fixed-width SIMD ops, `0` Relaxed SIMD, static `1/1` page, `0` `memory.grow`, no new imports — keeps existing `env.dsin`, `env.dcos`).
   - Verified existing `probeIdle` (`createWasmIdleController` `1,000 ms`, `.unref?.()`, `0` `Date.now()`, `disposeFeaturesWasmInstances()`, releasing `64 KiB -> 0 B` idle) via new `packages/worldgen/src/features/wasm/wasm.test.ts` (`69/600` LOC).
2. **`packages/worldgen/src/hull/wasm/*` (`hull-kernel.wat` `4,053 B -> 4,076 B <= 4,096 B`):**
   - Added `f64x2` `$hypot`, `f64x2` outward normal normalization + `v128.store offset=16` in `eval`, `v128.store offset=0` `(reliefM, heightM)` in `$evalScalar`, `i64x2.all_true` (`f64x2.gt` rib-intersection test), and `f64x2.floor` impact-scar grid hashing, factoring `$P032`/`$P048`/`$P086`/`$P145` globals (`37` fixed-width SIMD ops, `0` Relaxed SIMD, `0` imports, `0` `memory.grow`).
   - Wired `createWasmIdleController` (`1,000 ms`, `.unref?.()`, `0` `Date.now()`, `usedSinceIdleTick` guard for zero hot-loop syscall overhead) + `disposeHullWasmInstance()` in `runtime.ts` (`298/600` LOC, releasing `64–128 KiB -> 0 B` idle while keeping compiled `WebAssembly.Module` cached).
3. **`packages/worldgen/src/weather/wasm/point-*` (`point-kernel.wat` `3,914 B -> 3,964 B <= 4,096 B`):**
   - Added `f64x2` `$fade_x2`, `f64x2` gradient dot products `(d00, d01)` / `(d10, d11)` & `(a, b)` bilinear lerp in `$gradOctave`, and `v128.store` contiguous output writes (`windS/U`, `tempC/airDensity`, `precipCode/Rate`, `cloudCover/visM`, thin-air suppression) (`54` fixed-width SIMD ops, `0` Relaxed SIMD, `0` imports, static `1/1` page, `0` `memory.grow`).
   - Wired `createWasmIdleController` (`1,000 ms`, `.unref?.()`, `0` `Date.now()`, `usedSinceIdleTick` guard) + `disposeWeatherPointWasmInstance()` + `getWeatherPointWasmModule()` in `point-runtime.ts` (`326/600` LOC, releasing `64 KiB -> 0 B` idle).

## Measurements (`@arcward/perfkit` `measureBudget`, Node)

| Kernel | Before size -> After size | SIMD ops (`v128` / `relaxed`) | Before WASM | After WASM (vs TS) | Idle linear RAM |
| --- | --- | --- | --- | --- | --- |
| `features-probe-kernel.wasm` | `4,040 B` -> **`4,057 B`** | `55` / `0` | `vista24` `0.083 ms` (`2.55x`) / `snap64` `0.136 ms` (`4.08x`) | **`0.081–0.094 ms`** (**`2.42x`**) / **`0.126–0.135 ms`** (**`4.19–4.29x`**) | `64 KiB -> 0 B` |
| `hull-kernel.wasm` | `4,053 B` -> **`4,076 B`** | `37` / `0` | `32x32` `0.246 ms` / `65x65` `1.052 ms` | **`0.236 ms`** / **`0.995 ms`** | `64–128 KiB -> 0 B` |
| `point-kernel.wasm` | `3,914 B` -> **`3,964 B`** | `54` / `0` | `282 ns/sample` (`4.19x`) | **`273–274 ns/sample`** (**`4.02–4.39x`**) | `64 KiB -> 0 B` |

## Stage-1 Verification (`0` Chromium)
- `node packages/worldgen/src/{features,hull}/wasm/build.ts --check` & `node packages/worldgen/src/weather/wasm/point-build.ts --check` — all 3 PASS (`4,057 B`, `4,076 B`, `3,964 B`, all `<= 4,096 B`)
- `pnpm exec biome check packages/worldgen/src/features/wasm/ packages/worldgen/src/hull/wasm/ packages/worldgen/src/weather/wasm/point-*` — `13` files clean
- `pnpm --filter @arcward/worldgen exec vitest run src/wasm-idle.test.ts src/features/wasm.test.ts src/features/wasm/wasm.test.ts src/hull/wasm/wasm.test.ts src/weather/wasm/point-wasm.test.ts` — **5/5 files, 24/24 tests PASS** (`0`-ULP parity + fake-timer idle disposal & re-instantiation verified)
- `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict --browser=none` — run on pushed Stage-1 commit.
