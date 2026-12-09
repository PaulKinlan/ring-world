# Session Log: Hand-Written `<= 4,096 B` WAT/WASM DSP Kernel for `FaunaVoice` (`@arcward/audio`)

- **Tool / Model:** `antigravity gemini-flash-next` (`@render-post`)
- **Date:** 2026-12-09
- **Refs:** `#1309`, `#2049`
- **Owned Scope (`8` files; `0` edits to `packages/audio/src/index.ts`, `packages/audio/src/fauna/public.ts`, or `packages/audio/src/soundscape/`):**
  - `packages/audio/src/fauna/wasm/fauna-kernel.wat`
  - `packages/audio/src/fauna/wasm/build.ts`
  - `packages/audio/src/fauna/wasm/fauna-kernel.wasm` (`2,946 B`)
  - `packages/audio/src/fauna/wasm/bytes.ts`
  - `packages/audio/src/fauna/wasm/index.ts`
  - `packages/audio/src/fauna/voice.ts`
  - `packages/audio/src/fauna/voice.test.ts`
  - `docs/log/2026-12-09-audio-fauna-voice-wasm.md`

## Implementation

- Authored a hand-written zero-import WAT/WASM DSP block synthesis kernel (`fauna-kernel.wat` -> `2,946 B` `fauna-kernel.wasm <= 4,096 B`) compiling synchronously via `new WebAssembly.Module(bytes)` with zero imports.
- Implements the entire `FaunaVoice.render` sample loop in WebAssembly (`renderBlock(count, hasRight, mono)` up to `4,096` frames/call, chunked seamlessly for larger spans):
  - All `4` bird syrinx chirp slots (linear frequency sweep + 2.02x harmonic + exponential envelope + attack).
  - Both `2` soaring glider cry slots (quadratic frequency sweep + 1.5x harmonic + `sin(pi*frac)` window).
  - Both `2` ground herd lowing slots (gliding fundamental + 2x harmonic + `xorshift32` breath noise + herd ambient floor).
  - Nocturnal/twilight insect stridulation (`24 Hz` / `33 Hz` dual AM pulses + `bpA` / `bpB` `TptSvf` bandpass stages).
  - Mono downmix, dual shelter/submersion `TptSvf` lowpass filters (`lpL`, `lpR`), soft ceiling limiter (`tanh(x * 1.1) * 0.85`), and `1e-20` denormal flush.
  - Pure IEEE-754 `$sin(x)` (pi/2 Cody-Waite range reduction + degree-11/10 Horner polynomials, `< 1e-11` accuracy) and `$tanh(x)` (`< 1e-11` accuracy), eliminating per-sample JS->C++ libm calls.
- Added pure-JS base64 decoder fallback (`AudioWorkletGlobalScope`-safe when `atob` is absent), preallocated linear-memory views (`outL128`/`outR128` fast path matching `BLOCK = 128` with zero allocations), and transparent TS fallback when `WebAssembly` is absent or `setForceFaunaTsFallback(true)`.

## Benchmarks (Node, `48 kHz`, `128`-frame stereo quantum)

- **`fauna.test.ts` steady wildlife load:** **`20.76 µs/block` -> `8.58 µs/block`** (`2.42x` speedup)
- **Maxed-out simultaneous multi-voice load (`4` birds + `2` gliders + `2` herds + insects):** **`37.82 µs/block` -> `22.68 µs/block`** (`1.67x` speedup)

## Verification

- `node packages/audio/src/fauna/wasm/build.ts --check`: PASS (`fauna-kernel.wasm: 2946 bytes (<= 4096)`)
- `pnpm exec biome check --write`: PASS (`5` files `51ms`)
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm --filter @arcward/audio test` (Node + Chrome `AudioWorklet` browser suites): **`41/41` files (`199/199` tests) PASS in `10.67s`** (`<= 1e-6` WASM-vs-TS parity, `atob=undefined`, `WebAssembly=undefined`, multi-chunk `> 4096`)
- `pnpm turbo run typecheck lint --affected`: **`12/12` tasks PASS in `2.407s`**
- `pnpm --filter @arcward/web build`: PASS (`1.14s`)
