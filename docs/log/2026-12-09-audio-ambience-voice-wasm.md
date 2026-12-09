# Session Log: Hand-Written `<= 4,096 B` WAT/WASM DSP Kernel for `AmbienceVoice` (`@arcward/audio`)

- **Tool / Model:** `antigravity gemini-flash-next` (`@render-post`)
- **Date:** 2026-12-09
- **Refs:** `#2049`
- **Owned Scope (`7` files; `0` edits to `packages/audio/src/index.ts`, `packages/audio/src/ambience/public.ts`, or `packages/audio/src/soundscape/`):**
  - `packages/audio/src/ambience/wasm/ambience-kernel.wat`
  - `packages/audio/src/ambience/wasm/build.ts`
  - `packages/audio/src/ambience/wasm/ambience-kernel.wasm` (`2,271 B`)
  - `packages/audio/src/ambience/wasm/bytes.ts`
  - `packages/audio/src/ambience/wasm/index.ts`
  - `packages/audio/src/ambience/voice.ts`
  - `packages/audio/src/ambience/voice.test.ts`
  - `docs/log/2026-12-09-audio-ambience-voice-wasm.md`

## Implementation

- Authored a hand-written zero-import WAT/WASM DSP block-synthesis kernel (`ambience-kernel.wat` -> `2,271 B` `ambience-kernel.wasm <= 4,096 B`) compiling synchronously via `new WebAssembly.Module(bytes)` with zero imports.
- Implements the full per-sample synthesis inner loop inside scalar WebAssembly registers (`renderBlock(count, hasRight, mono)` up to `4,096` frames/call, chunked seamlessly for larger spans):
  - Exponential per-sample gain smoothing (`windBody`, `windWhistle`, `waterGainL`, `waterGainR`) and mono fallback energy scaling (`sqrt(waGL^2 + waGR^2) * SQRT1_2 * waterEnv`).
  - Bit-exact `xorshift32` PRNGs (`u32` unsigned shifts + exact `2^-31` power-of-two scaling) across all 4 independent wind/water noise channels.
  - All 4 stereo TPT state-variable filters (`windBody`, `windWhistle`, `waterBed`, `masterLp`) + `flushDenormal` (`1e-20` threshold).
  - Pure IEEE-754 `$tanh` (degree-15 odd Taylor fast path for `|x| < 0.25`, Cody-Waite `exp(2|x|)` range reduction + degree-9 Horner polynomial on `[0.25, 20)`, `copysign(1, x)` for `|x| >= 20`) eliminating per-sample JS->C++ libm `Math.tanh` calls.
- Added pure-JS base64 decoder fallback in `wasm/index.ts` when `atob` is unavailable (`AudioWorkletGlobalScope`), preallocated linear-memory views (`outL128`/`outR128` fast path matching `BLOCK = 128` with zero `.subarray()` or object allocations), and clean transparent TS fallback when `WebAssembly` is absent or `setForceAmbienceTsFallback(true)`.

## Benchmarks (Node, `48 kHz`, `128`-frame stereo quantum)

- **Baseline TypeScript `AmbienceVoice.render`:** `0.00568 ms` (`5.68 µs/block`; `@arcward/perfkit` `0.00563 ms`)
- **WAT/WASM `AmbienceVoice.render`:** `0.00192 ms` (`1.92 µs/block`; `@arcward/perfkit` `0.00213 ms`) — **`2.96x` speedup** (`-66%` AudioWorklet DSP time per block)

## Verification

- `node packages/audio/src/ambience/wasm/build.ts --check`: PASS (`ambience-kernel.wasm: 2271 bytes (<= 4096)`)
- `pnpm exec biome check --write`: PASS (`0` fixes remaining)
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm --filter @arcward/audio test` (Node + Chrome `AudioWorklet` browser suites): **`40/40` files (`198/198` tests) PASS in `7.14s`**, including `<= 1e-6` WASM-vs-TS parity across wind/water/surf/overdrive/mono/`right=null`/denormal/`>4096`-chunk sweeps, `atob=undefined` AudioWorklet decode, and `WebAssembly=undefined` TS fallback
- `pnpm turbo run typecheck lint --affected`: **`10/10` tasks PASS in `1.929s`**
- `pnpm --filter @arcward/web build`: PASS (`647ms`)
