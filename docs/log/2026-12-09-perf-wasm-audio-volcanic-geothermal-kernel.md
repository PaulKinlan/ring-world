# 2026-12-09 — Zero-Import WAT/WASM AudioWorklet DSP Kernel: `volcanic-geothermal`

- **Agent:** `antigravity` (`player-controller`, `gemini-4-neon-high`)
- **Branch:** `antigravity/perf-wasm-audio-volcanic-geothermal-kernel`
- **Issue links:** `Refs #736`
- **Scope:** `packages/audio/src/volcanic-geothermal/wasm/*`, `packages/audio/src/volcanic-geothermal/wasm.test.ts`, and minimal zero-allocation hook in `packages/audio/src/volcanic-geothermal/engine.ts` (`0` edits to `public.ts`, `worklet.ts`, `packages/core`, or `pnpm-lock.yaml`).

## Kernel Design & Invariants

- **Binary:** `packages/audio/src/volcanic-geothermal/wasm/volcanic-geothermal-kernel.wasm` — **`3,367 bytes`** (`<= 4,096 B` synchronous AudioWorklet/main-thread compilation budget), **`0` WASM imports**, static `1`-page linear memory (`65,536 B`, **`0` `memory.grow`**).
- **DSP Pipeline (`renderBlock(count, flags)`):**
  - Full zero-allocation stereo DSP loop for `VolcanicGeothermalEngine`:
    1. 45 ms exponential dezipper envelopes (`steamEnv`, `bubbleEnv`, `tremorEnv`, `gainEnv`) and deterministic `xorshift32` stereo white noise.
    2. Pressurized fumarole steam jet (dual stereo Chamberlin SVF bandpass filters + organic surge LFO, frozen under `reducedMotion`).
    3. 6-voice hydrothermal bubble pool with in-WASM voice spawning (`$spawnBubble`, degree-9 range-reduced `$expNeg` + degree-13 trap-free `$sin`) and exact `f32`-quantized voice arrays matching TS `Float32Array(6)`.
    4. Deep caldera sub-tremor bed (2-pole LP geological rumble + dual-harmonic bedrock resonance + swell LFO).
    5. Soft-knee limiter (`$softLimit`), optional mono fold-down, denormal flush (`< 1e-24 -> 0`), and `peakAbs` tracking.
- **Runtime & Fallback (`wasm/index.ts`):**
  - Pure-JS `atob`-free base64 decoder (`B64_LOOKUP`) safe inside `AudioWorkletGlobalScope`, Web Workers, and Node.
  - Zero heap allocations per quantum (`outL128`/`outR128`/`outL4096`/`outR4096` pre-sliced views over static 1-page linear memory; chunks arbitrary lengths `<= 4,096`).
  - Transparent pure-TS fallback when `WebAssembly === undefined` or dynamic compilation is disallowed.

## Verification

- `node packages/audio/src/volcanic-geothermal/wasm/build.ts --check`: PASS (`3,367 bytes <= 4,096`).
- `pnpm exec biome check packages/audio/src/volcanic-geothermal/`: `10` files clean (`0` warnings/errors).
- `pnpm --filter @arcward/audio exec tsc --noEmit`: `0` errors.
- `pnpm --filter @arcward/audio exec vitest run --project node src/volcanic-geothermal/wasm.test.ts src/volcanic-geothermal/volcanic-geothermal.test.ts`: `2/2` files, `10/10` tests PASS (`<= 1e-6` Float32 parity across active stereo fumaroles/bubbles/tremor, mono + `reducedMotion` + live seed & vacuum fadeout, `> 4096`-frame chunks, multi-engine interleaving + mid-stream WASM <-> TS switching, out-of-range/NaN phase guards, `atob`-free decode, `WebAssembly === undefined` fallback).
- **Measured CPU (`@arcward/perfkit` `measureBudget`, Rule-9 `10x` cap):**
  - 64x128 frames: WASM **`0.334 ms`** (**`5.22 us/block`**, `norm = 0.334 ms`) vs pure-TS **`0.796 ms`** (`12.43 us/block`, **`~2.38x`** speedup; real budget `2 ms`, 10x cap `20 ms`).
  - Single 128-frame quantum (`volcanic-geothermal.test.ts`): **`0.0066 ms`** (real budget `0.25 ms`).
- `node tools/check/src/cli.ts`: verified post-log.
- `pnpm --filter @arcward/web run build`: verified post-log.
