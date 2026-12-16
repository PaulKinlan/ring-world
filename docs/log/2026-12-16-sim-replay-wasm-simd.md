# Sim Replay WASM SIMD, RAM Shrink & Idle Disposal (#6791, Refs #5376)

Vectorized `codec-kernel.wat` with fixed-width WASM SIMD, reduced initial linear memory by `75%` (`8 -> 2` pages), and wired `1,000 ms` `.unref()` idle instance disposal in `packages/sim/src/replay/`.

## Changes

- [codec-kernel.wat](../../packages/sim/src/replay/wasm/codec-kernel.wat), `codec-kernel.wasm`, and [bytes.ts](../../packages/sim/src/replay/wasm/bytes.ts):
  - Initial linear memory reduced from `(memory (export "mem") 8 64)` (`512 KiB`) to `(memory (export "mem") 2 64)` (`128 KiB`, `-75%` initial RAM; still accommodates `2,048` ticks before growing cleanly up to `64` pages / `4 MiB`).
  - Vectorized `encodeBase64Url` (`12` raw input bytes -> `16` ASCII bytes per iteration via `i8x16.shuffle` + `i16x8.shr_u` / `i16x8.mul` + `i8x16.swizzle` 16-byte offset LUT, keeping the `3 -> 4` scalar tail) and `i32x4.eq` + `i32x4.all_true` idle-run tick scans in `$measure_ticks` and `$write_ticks` (`43` fixed-width SIMD ops via `wasm-objdump -d`, `0` Relaxed SIMD opcodes, `2,317 B <= 4,096 B`, `0` imports).
- [wasm.ts](../../packages/sim/src/replay/wasm.ts):
  - Added `REPLAY_WASM_IDLE_MS = 1000` `.unref()` idle timer (`0` `Date.now()`), `disposeReplayCodecWasmInstance()`, and `getReplayCodecWasmMemoryBytes()`, releasing live linear memory (`131,072 B -> 0 B` idle) while retaining the compiled `WebAssembly.Module` cache for zero-recompile resumption.
- [wasm.test.ts](../../packages/sim/src/replay/wasm.test.ts):
  - Verified `2`-page initial memory + dynamic growth above `2,048` ticks + `64`-page fail-closed bound, fixed-width `0xfd` SIMD with `0` Relaxed SIMD, exhaustive `0..64`-byte and `0..63`-alphabet base64url SIMD bit-exactness vs pure-TS `encodeCrashReplayTs`, and `1,000 ms` fake-timer idle disposal + cached-module re-instantiation.

## Measurements (`apple` silicon, Node v26.8.2)

- **WASM binary & RAM:** `2,008 B -> 2,317 B <= 4,096 B`; initial memory `8 pages (512 KiB) -> 2 pages (128 KiB)` (`-75%`), idle memory `0 B` after `1,000 ms`.
- **Direct WASM kernel benchmarks (5,000 iterations after warmup):**
  - `encodeBase64Url(16,000 B)`: `0.00499 ms -> 0.00194 ms` (`2.58x` speedup).
  - `encodeReplayTicks(2,000 idle ticks)`: `0.00223 ms -> 0.00213 ms` (`1.05x`).
- **Stage-1 off-GPU checks (`0` Chromium):** `node --experimental-strip-types packages/sim/src/replay/wasm/build.ts --check`, `biome check`, `vitest run src/replay/` (`2/2` files, `21/21` tests), and `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict --browser=none`.
