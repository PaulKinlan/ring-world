# 2026-12-09 — `perf(sim/replay,wasm)` (#1957)

- **Agent:** `[antigravity gemini-flash-next]` (`player-controller`)
- **Issue:** `#1957` (`#4415` `@coordinator` assignment, Refs `#181`)
- **Branch:** `antigravity/perf-sim-replay-wasm`

## What Was Done

1. **Zero-import synchronous WAT/WASM binary crash-replay encoder kernel** ([`packages/sim/src/replay/wasm/codec-kernel.wat`](../../packages/sim/src/replay/wasm/codec-kernel.wat)):
   - Compiles cleanly via `wat2wasm` (`node packages/sim/src/replay/wasm/build.ts`) to `2,007` bytes (`<= 4,096 B` synchronous `WebAssembly.Module` cap) with zero host imports (`WebAssembly.Module.imports(mod) === []`).
   - Implements bit-exact RLE steady-repeat compression (`<= 128`), sparse delta-varint/zigzag encoding (`varUint`, `varSint`, `f32` `dtS`/`flySpeed`), zero-allocation length probing (`$measure_ticks`), in-WASM prefix-trimming binary search (`encodeReplayTicks`), and base64url ASCII emission (`encodeBase64Url`) inside `>= 8` pages of linear memory (supporting transparent `memory.grow` above `14,336` ticks).
   - Generated [`bytes.ts`](../../packages/sim/src/replay/wasm/bytes.ts) / [`codec-kernel.wasm`](../../packages/sim/src/replay/wasm/codec-kernel.wasm) and added [`build.ts`](../../packages/sim/src/replay/wasm/build.ts) (`--check`).
2. **Synchronous WASM wrapper + `workerd`-safe TS fallback** ([`wasm.ts`](../../packages/sim/src/replay/wasm.ts), [`codec.ts`](../../packages/sim/src/replay/codec.ts)):
   - `encodeCrashReplay` packs quantized tick structs once into WASM linear memory, runs the binary search & byte stream encoding in one call via `tryEncodeCrashReplayWasm`, patches trimmed `anchor.tick`/`worldTick`, encodes base64url via WASM, and seamlessly falls back to exported `encodeCrashReplayTs` when `new WebAssembly.Module` fails (`workerd`) or raw buffers exceed bounds.
   - `decodeCrashReplay` stays in pure TS (`8.61 us` median for `1,800` ticks vs `9.67 us` across JS<->WASM object materialization & UTF-16 charCode copying, avoiding any decode regression).
3. **Tests** ([`wasm.test.ts`](../../packages/sim/src/replay/wasm.test.ts)):
   - Verifies `<= 4,096 B` (`2,007 B`), `WebAssembly.validate`, zero imports, bit-exact base64url & decoded trace parity vs TS across empty, RLE `> 128`, high-entropy binary-search trim, `16,000`-tick `memory.grow`, extreme `NaN`/`Infinity`/`1e308` clamping, `workerd` fallback, and Rule-9 `@arcward/perfkit` `measureBudget` (`< 10 ms` CI 10x cap on `< 1 ms` budget).

## Measurements

### Artifact Size

- `codec-kernel.wasm`: `2,007` bytes (cap `4,096` bytes; zero imports).

### `node --experimental-strip-types` (`15` rounds × `500` calls after `100` warmups, macOS Apple M-series)

| Scenario | Pure TS (`encodeCrashReplayTs`) | WASM (`encodeCrashReplay`) | Speedup (median) |
| --- | --- | --- | --- |
| `1,800` ticks (RLE + sparse deltas) | `27.42 us` min / `28.18 us` med | `11.75 us` min / `12.81 us` med | `2.20x` |
| `1,800` high-entropy ticks (prefix binary-search trim) | `249.01 us` min / `261.29 us` med | `27.10 us` min / `29.56 us` med | `8.84x` |

## Verification

- Verified cleanly via `biome check`, `wasm/build.ts --check`, `@arcward/sim typecheck`, `@arcward/sim` `vitest --project node src/replay/`, `tools/check`, `pnpm turbo typecheck lint --affected`, and `@arcward/web build`.
