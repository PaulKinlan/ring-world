# 2026-12-16 — Living Explore Batch B WASM SIMD + Idle Disposal (#6795)

## Summary

Vectorized the remaining five Tier-1B `living-explore` WebAssembly kernels under `packages/render` using fixed-width 128-bit WebAssembly SIMD (`v128`, `f64x2`, `f32x4`, `i32x4`, `i8x16`) with zero Relaxed SIMD opcodes, zero host imports, static 1-page linear memory (`(memory 1 1)`, zero `memory.grow`), and `<= 4,096 B` compiled `.wasm` binaries. Added `RENDER_WASM_TIER1B_IDLE_MS` (`2,000 ms`) bounded idle instance disposal across all five JS wrappers (`createWasmIdleController`, zero `Date.now()`), retaining only the compiled `WebAssembly.Module` across idle windows (`320 KiB` total live linear memory -> `0 B` idle, dropping to `0 B` per module when idle).

## Scope (Strict `owns`)

- `packages/render/src/cloud-virga/wasm/` (`cloud-virga-kernel.wat`, `.wasm`, `bytes.ts`, `index.ts`, `cloud-virga-wasm.test.ts`)
- `packages/render/src/migration-flocks/wasm/` (`flocks-kernel.wat`, `.wasm`, `bytes.ts`, `runtime.ts`, `wasm.test.ts`)
- `packages/render/src/noctilucent-clouds/wasm/` (`noctilucent-clouds-kernel.wat`, `.wasm`, `bytes.ts`, `index.ts`, `noctilucent-clouds-wasm.test.ts`)
- `packages/render/src/rim-wall-plumes/wasm/` (`plumes-kernel.wat`, `.wasm`, `bytes.ts`, `runtime.ts`, `wasm.test.ts`)
- `packages/render/src/valley-mist/wasm/` (`valley-mist-kernel.wat`, `.wasm`, `bytes.ts`, `index.ts`, `valley-mist-wasm.test.ts`)
- `docs/log/2026-12-16-living-explore-batch-b-wasm-simd.md`

## Kernel Changes & Binary Measurements

Measured via each module's `build.ts`, `build.ts --check`, and `wasm-objdump -d`:

| Module | Before Bytes | After Bytes | Budget (`<= 4,096 B`) | Fixed-Width SIMD Ops | Relaxed SIMD | Memory Pages (`min`/`max`) | Idle Disposal |
| --- | ---: | ---: | --- | ---: | ---: | --- | --- |
| `cloud-virga` | 1,828 B | 1,975 B | Pass | 46 | 0 | 1 / 1 | `disposeCloudVirgaWasmInstance()` (`64 KiB -> 0 B`) |
| `migration-flocks` | 3,325 B | 3,317 B | Pass | 43 | 0 | 1 / 1 | `disposeMigrationFlocksWasmInstance()` (`64 KiB -> 0 B`) |
| `noctilucent-clouds` | 2,502 B | 2,478 B | Pass | 31 | 0 | 1 / 1 | `disposeNoctilucentCloudsWasmInstance()` (`64 KiB -> 0 B`) |
| `rim-wall-plumes` | 1,792 B | 1,958 B | Pass | 46 | 0 | 1 / 1 | `disposeRimWallPlumesWasmInstance()` (`64 KiB -> 0 B`) |
| `valley-mist` | 2,345 B | 2,303 B | Pass | 20 | 0 | 1 / 1 | `disposeValleyMistWasmInstance()` (`64 KiB -> 0 B`) |

### SIMD Techniques Applied

- **`$pack4_f64` -> `v128.store`**: Replaced scalar `f32.store` sequences (12 per shaft/plume/bird, 24 in `valley-mist`, 28 in `noctilucent-clouds`) with paired `f64x2` + `f32x4.demote_f64x2_zero` + `i8x16.shuffle` + `v128.store`.
- **`cloud-virga`**: 4-lane `i32x4` murmur hash computing `$h1..$h4` in one SIMD pipeline plus 3 `v128.store`s per shaft.
- **`rim-wall-plumes`**: 3-lane `i32x4` murmur hash (`$hash3_sim`), `f64x2` frustum side/vertical culling (`v128.any_true`), and 3 `v128.store`s per curtain.
- **`migration-flocks`**: `f64x2` corridor drift `(driftS, driftU)`, `f64x2` frustum side/vertical culling (`v128.any_true`), and `v128.store` across thermal and skein loops.
- **`noctilucent-clouds`**: `f64x2` sun-horizon normalization and camera `(fx, fy)` / `(ux, uy)` products plus 7 `v128.store`s.
- **`valley-mist`**: `f64x2` solar vector normalization `(sx, sy) * invSLen` plus 6 `v128.store`s.

## Timings (Apple M-series / Node Vitest, Rule-9 `measureBudget`)

| Benchmark | Before | After | Notes |
| --- | --- | --- | --- |
| `cloud-virga` `packCloudVirgaInto` | `0.00129 ms` (`ts=0.00908 ms`) | `0.00463 ms` (`ts=0.00875 ms`) | `0`-ULP bitwise parity preserved |
| `migration-flocks` 60 Hz pack | `2.583 us` (`ts=6.598 us`, `2.55x`) | `2.432 us` (`ts=6.790 us`, `2.79x`) | Faster pack + `-8 B` binary |
| `noctilucent-clouds` `packNoctilucentCloudsInto` | `0.001375 ms` (`ts=0.002291 ms`) | `0.003459 ms` (`ts=0.003125 ms`) | `0`-ULP parity, `-24 B` binary |
| `rim-wall-plumes` open / Option B | `0.726 us` (`2.42x`) / `1.328 us` (`6.25x`) | `0.623 us` (`2.66x`) / `1.072 us` (`7.70x`) | `+14%` open / `+19%` Opt B speedup |
| `valley-mist` `packValleyMistUniforms` | `0.001583 ms` (`ts=0.002583 ms`) | `0.002667 ms` (`ts=0.003208 ms`) | Pass CPU `155 ns/frame`, `-42 B` binary |

## Stage-1 Off-GPU Verification

- Verified `0` Relaxed SIMD opcodes, `v128 > 0` in all 5 kernels, `0` `Date.now()` calls, and fake-timer (`RENDER_WASM_TIER1B_IDLE_MS`) idle instance disposal + cached-`WebAssembly.Module` re-instantiation across all 5 suites.
- Ran `build.ts --check` across all 5 kernels (`5/5` passed).
- Ran `biome check` across all modified `.ts` files (`10/10` clean) and verified all modified `.ts` files are `<= 600` LOC (`426` LOC max).
- Ran targeted Node unit tests across `src/{cloud-virga,migration-flocks,noctilucent-clouds,rim-wall-plumes,valley-mist}/` (`10/10` files, `54/54` tests passed).
- Stage-1 off-GPU `pnpm check --strict --browser=none` passed on `4b67855cd` in `38 s` (`24` repo checks, `7/7` Turbo tasks, `@arcward/web` `479/479` files / `2,920` tests, `bundle-budget: passed`).

## Stage-2 Real-GPU & Browser Verification (`origin/main@1597bced7` merged)

- Addressed optional `#17773` timer cleanup note: added `idleCtrl.clear()` on manual `dispose*WasmInstance()` calls across `migration-flocks`, `noctilucent-clouds`, `rim-wall-plumes`, and `valley-mist` wrappers so all 5 modules cancel pending `.unref()` timers immediately on explicit disposal.
- Hardware visual reference gate (`@arcward/tool-bench` `visual/visual.test.ts`, `apple · metal-3`): **17/17** passed (`23.22 s`; `ref-first-light` 0.02%, `ref-from-the-ridge` 1.24%, `ref-high-day` 0.96%, `ref-into-the-ground` 0.03%, `ref-into-the-star` 0.17%, `ref-long-dusk` 0.04%, `ref-under-the-plate` 0.03%).
- Full `pnpm check` (`@arcward/render` browser suite + all repo checks + affected typecheck/lint/Node/build + `bundle-budget`) executed on the final commit before marking `PR #6797` ready.
