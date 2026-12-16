# 2026-12-16 — Batch 7 Fixed-Width v128 WASM SIMD + Idle Disposal (#6748, Refs #5376)

Vectorized the Batch 7 worldgen WASM kernels (`volcanic-caldera-v1`, `cloud-forest-v1`, `archipelago-v1`) with fixed-width 128-bit WASM SIMD (`i32x4`, `f64x2`), added `createWasmIdleController` (`1,000 ms`, `.unref()`, zero `Date.now()`) idle disposal to all three runtimes, and preserved `0-ULP` height/material parity against pure TypeScript and `<= 4,096 B` kernel budgets.

## Summary of Changes

1. **Fixed-width v128 WASM SIMD kernels (`0` Relaxed SIMD, `0` imports, static `(memory (export "mem") 2 2)`):**
   - `packages/worldgen/src/generators/volcanic-caldera-wasm/volcanic-caldera-kernel.wat`:
     - Vectorized radial distance calculation with `f64x2` Veltkamp split/FMA-free `$dhypot`.
     - Vectorized 4-corner lattice integer hashing and gradient linear mixing via `i32x4` `$hash4GradMix`.
     - Unified paired-column evaluation (`$accumField` + `$normPairLp`) computing two grid columns per iteration in `f64x2` while handling odd columns cleanly inside a single loop, keeping binary size under `4,096 B` (`4,029 B`, `99` SIMD opcodes).
   - `packages/worldgen/src/generators/cloud-forest-wasm/cloud-forest-kernel.wat`:
     - Vectorized `$hash4GradMix` (`i32x4`) and `$prepColumns` shared wrapping + dual hash setup.
     - Merged FBM and tepui field accumulation around a shared `$evalNoiseRow` single-loop pair SIMD path (`4,060 B`, `71` SIMD opcodes).
   - `packages/worldgen/src/generators/archipelago-wasm/archipelago-kernel.wat`:
     - Vectorized radial distance calculation (`f64x2` `$dhypot`), `$hash4GradMix` (`i32x4`), and unified single-loop paired-column `$accumField` (`4,082 B`, `91` SIMD opcodes).
   - Rebuilt committed `.wasm` binaries and `bytes.ts` modules via each module's `build.ts`.
2. **Idle instance disposal (`1,000 ms`, `.unref()`, zero `Date.now()`):**
   - Wired `createWasmIdleController` into `volcanic-caldera-wasm/runtime.ts` (`441` lines), `cloud-forest-wasm/runtime.ts` (`407` lines, also resetting `runtimeLoadAttempted = false`), and `archipelago-wasm/runtime.ts` (`369` lines), exporting `dispose*WasmInstance()` helpers and clearing timers on `reset*WasmForTest()`.
3. **Tests (`wasm.test.ts` across all three generators):**
   - Verified fixed-width v128 opcodes in `.wat`, `0xfd` prefix in `.wasm` bytes, zero `relaxed_*` opcodes, zero `Date.now()`, zero `atob`/`Buffer`, zero `memory.grow` (`mem.grow(1)` throws `RangeError` on static `2/2` page memory).
   - Added fake-timer (`999 ms` retained, `1,000 ms` disposed) + explicit `dispose*WasmInstance()` + post-idle `0-ULP` parity tests.

## Kernel Budgets & Binary Metrics

| Kernel | Baseline Size | Post-SIMD Size | SIMD Opcodes | Relaxed Opcodes | Static Memory |
| --- | ---: | ---: | ---: | ---: | --- |
| `volcanic-caldera-kernel.wasm` | 3,907 B | 4,029 B | 99 | 0 | 2 / 2 pages |
| `cloud-forest-kernel.wasm` | 3,950 B | 4,060 B | 71 | 0 | 2 / 2 pages |
| `archipelago-kernel.wasm` | 3,956 B | 4,082 B | 91 | 0 | 2 / 2 pages |

## Performance Measurements (9-Round Vite SSR Pure-Node Median, `bishop` Preset)

Command run inside `packages/worldgen` comparing pure TS (`WASM disabled`) vs scalar WASM (baseline) and vectorized SIMD WASM (post-edit) on `L0 { level: 0, ts: 3, tu: 0 }` and `L6 { level: 6, ts: 0, tu: 0 }` (`warmups=3, rounds=9`):

| Generator | Tile | Pure TS (ms) | Baseline Scalar WASM (ms) | Post-SIMD WASM (ms) | TS / SIMD Speedup | Scalar / SIMD |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| `volcanic-caldera-v1` | `L0` | 14.564 | 0.403 | 0.276 | 52.7x | 1.46x |
| `volcanic-caldera-v1` | `L6` | 9.226 | 0.304 | 0.222 | 41.5x | 1.37x |
| `cloud-forest-v1` | `L0` | 8.928 | 0.375 | 0.243 | 36.7x | 1.54x |
| `cloud-forest-v1` | `L6` | 6.335 | 0.275 | 0.163 | 38.9x | 1.69x |
| `archipelago-v1` | `L0` | 15.974 | 0.268 | 0.213 | 75.1x | 1.26x |
| `archipelago-v1` | `L6` | 11.166 | 0.254 | 0.224 | 49.9x | 1.13x |

Targeted Vitest `--project node` budget checks (`measureBudget`):
- `volcanic-caldera-wasm`: `wasm=0.330 ms` (`norm=0.330 ms`) vs `ts=15.153 ms` (`~45.9x` info; Rule-9 cap `200 ms`).
- `cloud-forest-wasm`: `wasm=0.183 ms` (`norm=0.183 ms`) vs `ts=9.378 ms` (`~51.3x` info; Rule-9 cap `20 ms`).
- `archipelago-wasm`: `wasm=0.255 ms` (`norm=0.255 ms`) vs `ts=17.712 ms` (`~69.4x` info; Rule-9 cap `20 ms`).

## Checks (Stage-1 Off-GPU, Zero Chromium)

- `build.ts --check` passed on all 3 kernels.
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/generators/volcanic-caldera-wasm/wasm.test.ts src/generators/cloud-forest-wasm/wasm.test.ts src/generators/archipelago-wasm/wasm.test.ts src/volume/wasm-simd.test.ts`: `4/4` files, `20/20` tests passed.
- Full Stage-1 `env -u CI TURBO_FORCE=true pnpm check --strict --browser=none` run recorded on PR commit before Draft PR handoff.
