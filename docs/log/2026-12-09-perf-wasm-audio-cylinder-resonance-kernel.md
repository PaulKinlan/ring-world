# 2026-12-09: `cylinder-resonance` Zero-Import WAT/WASM DSP Kernel (`Refs #736`)

- **Tool / Model:** Antigravity (`render-trees`)
- **Branch:** `antigravity/perf-wasm-audio-cylinder-resonance-kernel` (from `origin/main` `0f6a7014`)

## What Was Done

Implemented a zero-import, static single-page (`65,536 B`, `0` `memory.grow`), synchronous-compilation (`3,036 B <= 4,096 B`) WAT/WASM stereo DSP synthesis kernel for `@arcward/audio` `CylinderResonanceEngine`:

1. **`packages/audio/src/cylinder-resonance/wasm/cylinder-resonance-kernel.wat` (`cylinder-resonance-kernel.wasm`, `bytes.ts`, `build.ts`):**
   - Compiled cleanly with `wat2wasm` (`/opt/homebrew/bin/wat2wasm`) to **`3,036 B`** (`<= 4,096 B` synchronous `WebAssembly.Module` cap across AudioWorkletGlobalScope, Web Workers, browsers, and Node).
   - Static 1-page linear memory layout (`0..431` B scalar targets, envelopes, phases, 2-pole Coriolis & 3x SVF filter states, and `1024..33791` B `outL[4096]`/`outR[4096]` `Float32Array` output buffers).
   - Implements deterministic `xorshift32` noise (`#nextWhite`), `45 ms` de-zippering, Coriolis air circulation + structural hull sub-bed (`radiusM`/`gravityG` tuned), earth-damped land-strip SVF warmth, Option B window-strip crystalline shimmer, zero-G axial-hub cavern air (`$sin` quadrant-folded 13th-degree Taylor), denormal flush, exact mono collapse, and soft-knee limiter (`0.68..0.90`).
2. **`packages/audio/src/cylinder-resonance/wasm/runtime.ts`:**
   - Pure-JS `B64_LOOKUP` decoder (`atob`/`Buffer`-free for `AudioWorkletGlobalScope`), `new WebAssembly.Module` + `imports.length === 0` verification, per-engine isolated `WebAssembly.Instance` views, zero-allocation `copyOutputs` (`outL.set(outL128)` fast path), and automatic `512 B` pure-TypeScript fallback when `WebAssembly` is missing or compilation throws (`workerd`).
3. **`packages/audio/src/cylinder-resonance/engine.ts`:**
   - Wired `CylinderResonanceEngine` directly onto `CylinderResonanceKernelViews` (`createCylinderResonanceWasmViews()`), preserving exact `0.0000` airless/open-rim fast-path silence, `setSample()`, `reset()`, `getStats()`, `> 4,096`-frame chunking, and seamless mid-stream pure-TS fallback (`#processBlockTs`).
4. **`packages/audio/src/cylinder-resonance/wasm.test.ts`:**
   - Verified `<= 4,096 B` binary cap, zero WASM imports, static `65,536 B` memory, `atob`/`Buffer`-free decoding, `resolveWat2Wasm() !== null`-guarded `build.ts --check`, `<= 1e-6` Float32 parity across `44.1 / 48 / 96 kHz` (land strip, Option B window strip, axial cavern climb, high gravity, mono fold-down, `reducedMotion`, vacuum decay, `193` odd and `5,000` multi-chunk blocks), dual interleaved engines, mid-stream TS fallback toggling, missing/throwing `WebAssembly` fallback, and Rule-9 CPU budget (`measureBudget`).

## Measurements

- **Kernel Size:** `3,036 B` (`<= 4,096 B`), `0` WASM imports, `1` static page (`65,536 B`, `0` `memory.grow`).
- **Rule-9 `128`-frame stereo block (`48 kHz`, `200` blocks/round via `measureBudget`):**
  - WASM: **`6.73 us/block`** (`norm = 0.00673 ms`, vs `0.25 ms` real budget and `2.50 ms` 10x CI cap)
  - Pure TS: **`12.00 us/block`** (**`1.78x` speedup**)
  - Float32 Differential Parity (`44.1 / 48 / 96 kHz`): **`<= 1e-6`** (`maxAbsDiff`).
