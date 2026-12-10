# 2026-12-09 — perf-wasm-audio-builders-gate-kernel

**Agent:** `[antigravity gemini-flash-next]` (Wave 60+ swarm dispatch `#9798`, Step 1)  
**Branch:** `antigravity/perf-wasm-audio-builders-gate-kernel` (off `867f63758`)

## Scope

Zero-import synchronous WAT/WASM DSP kernel for `BuildersGateEngine` (`packages/audio/src/builders-gate/engine.ts`), keeping `worklet.ts`, `start.ts`, `public.ts`, `types.ts`, `soundscape/dsp.ts`, `packages/audio/src/index.ts`, `packages/core`, and `pnpm-lock.yaml` completely untouched.

## Changes

- Added `packages/audio/src/builders-gate/wasm/builders-gate-kernel.wat` and compiled `packages/audio/src/builders-gate/wasm/builders-gate-kernel.wasm` (`1,929` bytes `<= 4,096` B, `0` WASM imports, static 1-page `65,536` B linear memory, `0` `memory.grow`, exports `[mem, renderBlock]`).
  - Evaluates all 4 synthesis layers (`gateChoir` 4-partial ring-seeded choir + LFO, `orbitalCabinHush` `XorShift32` + `TptSvf` bandpass + 62 Hz gyro sine, `railResonance` fundamental + 3rd harmonic, and 4-voice polyphonic gate-crossing surges) using range-reduced 15th-order odd Taylor `$sinTurns`, `softClip`, denormal flush (`1e-20`), stereo/mono fold-down, and cumulative peak tracking.
- Added `packages/audio/src/builders-gate/wasm/build.ts` (`resolveWat2Wasm(): string | null` + `--check` tolerance when `wat2wasm` is absent) and generated `packages/audio/src/builders-gate/wasm/bytes.ts`.
- Added `packages/audio/src/builders-gate/wasm/index.ts` with a pure-JS `Int16Array(128)` `B64_LUT` decoder (`AudioWorkletGlobalScope`-safe, zero `atob`/`Buffer` references) and zero-allocation buffer copy (`outL128`/`outR128` fast path).
- Hooked `packages/audio/src/builders-gate/engine.ts` (`#renderBlockWasm`) with transparent pure-TS fallback when synchronous `WebAssembly.Module` compilation is unavailable or disabled.
- Added `packages/audio/src/builders-gate/wasm.test.ts` testing `<= 4,096` B cap, `0` imports, static 1-page memory (`grow(1)` throws), `atob`/`Buffer` absence, `resolveWat2Wasm() !== null`-guarded `build.ts --check`, `<= 1e-6` Float32 parity across all phases/surges/vacuum fade/mono/chunking/dual engines, missing `WebAssembly` fallback, and Rule-9 `measureBudget`.

## Checks & Measurements

- `node packages/audio/src/builders-gate/wasm/build.ts --check` (and under `PATH=/usr/bin:/bin`): `OK: builders-gate-kernel.wasm (1929 B <= 4096 B) and bytes.ts match builders-gate-kernel.wat`.
- `biome check src/builders-gate`: `Checked 10 files in 6ms. No fixes applied.`
- `tsc -p tsconfig.json --noEmit` (`@arcward/audio`): `PASS` (`exit 0`).
- `vitest run --project node src/builders-gate/builders-gate.test.ts src/builders-gate/wasm.test.ts`: `2/2` test files (`6/6` tests, `513ms`).
  - `[builders-gate-wasm] 128-frame DSP: WASM=5.94 us/blk vs TS=30.13 us/blk (5.07x, real budget < 50 us)` (also measured `5.36x` inside full `@arcward/audio` suite and `5.17x` under stripped `PATH` without `wat2wasm` in `PATH`).
  - `[builders-gate] CPU per 128-frame block: raw=0.0061 ms` (`< 0.05 ms` budget).
- `vitest run --project node` (`@arcward/audio` full node suite): `71/71` test files (`408/408` tests, `3.69s`).
- `node tools/check/src/cli.ts`: `17/17` checks passed.
- `@arcward/web` Vite build: `✓ built in 1.54s`.
