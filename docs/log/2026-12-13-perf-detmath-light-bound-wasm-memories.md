# 2026-12-13 — `perf(detmath,light): bound remaining WASM linear memories` (#5832)

## Summary

Added explicit maximum page caps to all remaining unbounded WebAssembly linear memory declarations in `@arcward/detmath` (`4` modules), `@arcward/light` (`1` module), and `demos/terminator-weather-lab` (`1` demo module), rebuilt all `.wasm` binaries via `wat2wasm` and generated `.ts` payload modules, and added runtime `.grow()` ceiling checks to existing parity tests.

## Linear Memory Bounds (Before -> After)

| Module | File | Before | After | Binary Bytes (`<= 4,096`) | Cap (`KiB` / `MiB`) |
| --- | --- | --- | --- | --- | --- |
| `detmath-elem` | `packages/detmath/wasm/detmath-elem.wat` | `(memory (export "mem") 2)` | `(memory (export "mem") 2 2)` | `3,300` -> `3,301` | `128 KiB` (`2` pages) |
| `detmath-pow` | `packages/detmath/wasm/detmath-pow.wat` | `(memory (export "mem") 2)` | `(memory (export "mem") 2 2)` | `2,412` -> `2,413` | `128 KiB` (`2` pages) |
| `detmath-rempio2` | `packages/detmath/wasm/detmath-rempio2.wat` | `(memory (export "mem") 2)` | `(memory (export "mem") 2 2)` | `3,067` -> `3,068` | `128 KiB` (`2` pages) |
| `detmath-trig` | `packages/detmath/wasm/detmath-trig.wat` | `(import "rem" "mem" (memory 2))` | `(import "rem" "mem" (memory 2 2))` | `1,564` -> `1,565` | `128 KiB` (`2` pages) |
| `light-kernel` | `packages/light/src/wasm/light-kernel.wat` | `(memory (export "mem") 2)` | `(memory (export "mem") 2 2)` | `4,052` -> `4,053` | `128 KiB` (`2` pages) |
| `terminator` | `demos/terminator-weather-lab/terminator.wat` | `(memory (export "mem") 2)` | `(memory (export "mem") 2 1024)` | `535` -> `537` | `64 MiB` (`1,024` pages; matches `MAX_WASM_MEMORY_BYTES`) |

## Verification & Measurements

- **Static WASM Fleet Audit (`scanRepoWasmFleet('.')`):**
  - Before: `TOTAL: 164`, `UNBOUNDED: 52` (`packages/detmath: 4`, `packages/light: 1`, `demos/terminator-weather-lab: 1`).
  - After: `TOTAL: 164`, `UNBOUNDED: 46` (`packages/detmath: 0`, `packages/light: 0`, `demos/terminator-weather-lab: 0`).
- **WAT/WASM Parity & Build Checks:**
  - `pnpm --filter @arcward/detmath wasm:check` passed (`detmath-{elem,pow,rempio2,trig}.wasm` & `src/wasm/bytes*.ts` match).
  - `node packages/light/src/wasm/build.ts --check` passed (`light-kernel.wasm` & `bytes.ts` match).
  - `@arcward/detmath:test:node`: `7/7` files, `83/83` tests passed (0-ULP TS parity + runtime `mem.grow(1)` `RangeError` bounds checks).
  - `@arcward/light:test:node`: `11/11` files, `75/75` tests passed (`[light-wasm] batch1024 squares: wasm=0.1380ms vs ts=0.5972ms (4.33x); track-sun batch: wasm=0.0930ms vs ts=0.6004ms (6.46x); track-sun scalar1024: wasm=0.3960ms vs ts=0.8235ms (2.08x)` + runtime `mem.grow(1)` `RangeError` check).
  - `pnpm exec vitest run --dir demos/terminator-weather-lab physics.test.ts`: `1/1` file, `6/6` tests passed (`maxDiff=0.00e+0`, `4096-cell wasm=0.0814ms ts=0.1037ms speedup=1.27x`, runtime `mem.grow(1023)` `RangeError` check).
- **Detmath Node Micro-Benchmark (`pnpm --filter @arcward/detmath bench:node`, Apple Silicon):**
  - Baseline -> After:
    - `sin |x|<10`: `134.0 M/s (0.39x)` -> `155.3 M/s (0.47x)`
    - `sin |x|<2^20 pi`: `50.9 M/s (0.33x)` -> `58.0 M/s (0.33x)`
    - `cos |x|<10`: `63.6 M/s (0.94x)` -> `75.8 M/s (0.92x)`
    - `tan |x|<10`: `53.1 M/s (0.91x)` -> `60.6 M/s (0.98x)`
    - `atan`: `45.5 M/s (0.52x)` -> `80.3 M/s (1.26x)`
    - `atan2`: `7.1 M/s (3.00x)` -> `60.5 M/s (1.14x)`
    - `exp`: `43.3 M/s (2.45x)` -> `77.0 M/s (1.38x)`
    - `log`: `84.4 M/s (1.32x)` -> `79.3 M/s (1.37x)`
    - `pow`: `28.3 M/s (2.42x)` -> `26.4 M/s (2.48x)`
    - `hypot`: `80.1 M/s (1.20x)` -> `78.1 M/s (1.22x)`
- **Full Strict Off-GPU Check:** recorded below after commit (`pnpm check --strict --browser=none`).
