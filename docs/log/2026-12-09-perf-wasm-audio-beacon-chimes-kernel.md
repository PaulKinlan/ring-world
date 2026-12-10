# 2026-12-09: `beacon-chimes` Zero-Import WAT/WASM DSP Kernel (`Refs #736`)

- **Tool / Model:** Antigravity (`render-trees`)
- **Branch:** `antigravity/perf-wasm-audio-beacon-chimes-kernel` (from `origin/main` `0f6a7014`)

## What Was Done

Implemented a zero-import, static single-page (`65,536 B`, `0` `memory.grow`), synchronous-compilation (`1,908 B <= 4,096 B`) WAT/WASM stereo DSP synthesis kernel for `@arcward/audio` `BeaconChimesEngine`:

1. **`packages/audio/src/beacon-chimes/wasm/beacon-chimes-kernel.wat` (`beacon-chimes-kernel.wasm`, `bytes.ts`, `build.ts`):**
   - Compiled cleanly with `wat2wasm` (`/opt/homebrew/bin/wat2wasm`) to **`1,908 B`** (`<= 4,096 B` synchronous `WebAssembly.Module` cap across AudioWorkletGlobalScope, Web Workers, browsers, and Node).
   - Static 1-page linear memory layout (`0..127` B scalar/master/peak state, `256..1279` B 4x `256 B` `VoiceSlot` structs, `2048..34815` B `outL[4096]`/`outR[4096]` `Float32Array` output buffers).
   - Implements deterministic `xorshift32` PRNG, per-sample `45 ms` de-zippered gain/frequency ramps across 4 spatial voices, 3-partial additive harmonic synthesis + shimmer modulation (`$sin` quadrant-folded 13th-degree Taylor), stochastic bell chime ping triggers & decays, master ramp, exact mono fold-down, denormal flush, and C1 soft-knee limiter (`0.68..0.90`).
2. **`packages/audio/src/beacon-chimes/wasm/runtime.ts`:**
   - Pure-JS `B64_LOOKUP` decoder (`atob`/`Buffer`-free for `AudioWorkletGlobalScope`), `new WebAssembly.Module` + `imports.length === 0` verification, per-engine isolated `WebAssembly.Instance` views, zero-allocation `copyOutputs` (`outL.set(outL128)` fast path), and automatic `1,280 B` pure-TypeScript fallback when `WebAssembly` is missing or compilation throws (`workerd`).
3. **`packages/audio/src/beacon-chimes/engine.ts`:**
   - Wired `BeaconChimesEngine` directly onto `BeaconChimesKernelViews` (`createBeaconChimesWasmViews()`), preserving exact `0.0000` airless fast-path silence, `setParams()`, `reset()`, `getStats()`, `> 4,096`-frame chunking, and seamless mid-stream pure-TS fallback (`#processChunkTs`).
4. **`packages/audio/src/beacon-chimes/wasm.test.ts`:**
   - Verified `<= 4,096 B` binary cap, zero WASM imports, static `65,536 B` memory, `atob`/`Buffer`-free decoding, `resolveWat2Wasm() !== null`-guarded `build.ts --check`, `<= 1e-6` Float32 parity across `44.1 / 48 / 96 kHz` (all 4 categories, Doppler shift, mono fold-down, `reducedMotion`, airless decay, `193` odd and `5,000` multi-chunk blocks), dual interleaved engines, mid-stream TS fallback toggling, missing/throwing `WebAssembly` fallback, and Rule-9 CPU budget (`measureBudget`).

## Measurements

- **Kernel Size:** `1,908 B` (`<= 4,096 B`), `0` WASM imports, `1` static page (`65,536 B`, `0` `memory.grow`).
- **Rule-9 `128`-frame 4-voice stereo block (`48 kHz`, `200` blocks/round via `measureBudget`):**
  - WASM: **`9.12 us/block`** (`norm = 0.00912 ms`, vs `0.25 ms` real budget and `2.50 ms` 10x CI cap)
  - Pure TS: **`17.35 us/block`** (**`1.90x` speedup**)
  - Float32 Differential Parity (`44.1 / 48 / 96 kHz`): **`<= 1e-6`** (`maxAbsDiff`).
