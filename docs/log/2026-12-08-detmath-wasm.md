# Deterministic maths compiled to WebAssembly (#109)

- **Tool / model:** Antigravity (`gemini-4-neon-high`)
- **Date:** 2026-12-08
- **Task / issue:** `detmath-wasm` (#109)
- **Branch:** `antigravity/detmath-wasm-1`
- **Proposed decision record:** `docs/decisions/2026-12-08-detmath-wasm-toolchain.md`

## Summary of changes

- Compiled all 9 transcendental functions (`dsin`, `dcos`, `dtan`, `datan`, `datan2`, `dexp`, `dlog`, `dpow`, `dhypot`) into four modular WebAssembly Text Format (`.wat`) sources under `packages/detmath/wasm/`, preserving bit-for-bit identity with the fdlibm/musl TypeScript reference (0 golden vector changes across `detmath`, `noise`, and `ringspec`):
  - `wasm/detmath-elem.wat` -> `wasm/detmath-elem.wasm` (**3,300 bytes**)
  - `wasm/detmath-pow.wat` -> `wasm/detmath-pow.wasm` (**2,412 bytes**)
  - `wasm/detmath-rempio2.wat` -> `wasm/detmath-rempio2.wasm` (**3,067 bytes**)
  - `wasm/detmath-trig.wat` -> `wasm/detmath-trig.wasm` (**1,564 bytes**, imports `mem` and `rempio2` from `detmath-rempio2`)
- Every module is strictly `<= 4,096` bytes so synchronous `new WebAssembly.Module(bytes)` succeeds on browser main threads, Web Workers, and Node without making `@arcward/detmath`'s public API async.
- Added `wasm/build.ts` (`pnpm wasm:build` / `pnpm wasm:check`) generating committed `.wasm` binaries and `src/wasm/bytes.ts` so CI needs zero native compilers (`wabt` adds 0 ms to CI).
- Added `src/wasm/runtime.ts` with direct Wasm export bindings and bulk `Float64Array` entry points (`dsinBatch`, `dcosBatch`, `dtanBatch`, `dexpBatch`, `dlogBatch`, `dpowBatch`, `datan2Batch`), switched `src/index.ts` exports to WebAssembly, and kept the TypeScript port in `src/` as the bit-for-bit reference tested in both Node (`src/wasm.test.ts`) and Chromium (`src/wasm.browser.test.ts`).

## Measurements (macOS Apple Silicon, Node v25.3.0 & Chromium)

### 1. Scalar throughput: before (TypeScript) vs after (WebAssembly) vs `Math.*`

Measured with `pnpm --filter @arcward/detmath bench:node` (plain Node) and `pnpm --filter @arcward/detmath bench` (Chromium, 4,096 inputs per pass):

| Function | Node TS (M/s) | Node Wasm (M/s) | Node vs `Math` | Chromium TS (M/s) | Chromium Wasm (M/s) | Chromium vs `Math` (< 3x target) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `sin \|x\|<10` | 95.0 | **162.8** | 0.44x | 95.5 | **81.5** | 1.61x |
| `sin \|x\|<2^20 pi` | 54.8 | **60.9** | 0.36x | 72.8 | **62.1** | 1.68x |
| `cos \|x\|<10` | 71.7 | **77.8** | 0.96x | 95.8 | **86.7** | 1.42x |
| `tan \|x\|<10` | 53.7 | **65.0** | 0.99x | 65.9 | **67.5** | 1.62x |
| `atan` | 77.8 | **89.0** | 1.14x | 110.7 | **97.3** | 1.40x |
| `atan2` | 48.4 | **68.6** | 1.16x | 55.7 | **76.4** | 1.28x |
| `exp` | 60.8 | **87.0** | 1.16x | 73.4 | **93.5** | 1.72x |
| `log` | 74.1 | **85.7** | 1.25x | 119.0 | **95.7** | 1.60x |
| `pow` | 22.9 | **28.4** | 2.44x | 29.9 | **28.0** | 2.56x |
| `hypot` | 94.0 | **80.2** | 1.15x | 93.7 | **84.4** | 1.61x |

### 2. Step 1 comparison in Chromium: TS vs Wasm scalar vs Wasm bulk (`*Batch`) & 8-octave FBM fill

Measured with `pnpm --filter @arcward/detmath exec vitest bench --run --project chromium-isolated src/wasm-compare.bench.ts`:

| Operation (4,096 floats) | TS (M/s) | Wasm scalar (M/s) | Wasm batch (M/s) | Batch speedup vs TS |
| --- | ---: | ---: | ---: | ---: |
| `sin` | 110.6 | 141.0 (1.27x) | **152.8** | **1.38x** |
| `cos` | 89.3 | 76.6 (0.86x) | **155.3** | **1.74x** |
| `tan` | 66.8 | 65.2 (0.98x) | **118.4** | **1.77x** |
| `exp` | 72.5 | 88.5 (1.22x) | **217.0** | **2.99x** |
| `log` | 111.3 | 90.5 (0.81x) | **191.8** | **1.72x** |
| `pow` | 36.6 | **53.0** (1.45x) | 51.1 | 1.40x |
| `atan2` | 51.9 | 70.9 (1.36x) | **131.0** | **2.52x** |

**Whole 8-octave 2D FBM grid fill (65×65 = 4,225 points × 8 octaves) in Chromium:**
- JS FBM loop: **0.286 ms** (3,503 grids/s)
- Wasm FBM loop (including copying 4,225 `f64`s out of linear memory): **0.221 ms** (4,536 grids/s) — **1.30x faster**, bit-for-bit identical.

**Takeaway:** Bulk entry points pay significantly for unary/two-arg array sweeps (`exp` 2.99x, `atan2` 2.52x, `tan` 1.77x, `cos` 1.74x, `log` 1.72x, `sin` 1.38x, beating native `Math.exp` and `Math.log` in Chromium), while `pow` is already compute-bound on scalar Wasm (`1.45x` vs TS). Moving a full 8-octave noise loop into Wasm yields an additional ~1.30x speedup when needed in a future task.

## Verification

- `pnpm --filter @arcward/detmath wasm:check`: all 4 `.wasm` binaries and `src/wasm/bytes.ts` match `.wat` sources byte-for-byte, all `<= 4,096` bytes.
- `pnpm --filter @arcward/detmath typecheck && lint && test`: 8 test files, 97/97 tests passed (828 ms) in Node and Chromium (including synchronous main-thread compilation, 2,430/2,430 bit-exact golden comparisons against the retained TS reference, and bulk chunk-boundary tests).
- `pnpm --filter @arcward/noise test`: 4 files, 38/38 passed (1.01 s; `golden/noise.json` unchanged).
- `pnpm --filter @arcward/ringspec test`: 3 files, 23/23 passed (816 ms; goldens unchanged).
- `pnpm --filter @arcward/worldgen test`: verified cleanly.
- `node tools/check/src/cli.ts`: passed (layers, imports, determinism, task files).
