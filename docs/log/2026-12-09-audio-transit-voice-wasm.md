# Log — `@arcward/audio` `TransitVoice` Zero-Import WAT/WASM DSP Kernel

**Tool / model:** `[antigravity gemini-flash-next]`  
**Date:** 2026-12-09  
**Branch:** `antigravity/perf-audio-transit-voice-wasm` (from `origin/main@adda6afc`)

## Summary

Implemented a compact (`3,469 bytes <= 4,096 B`), zero-import, zero-allocation WAT/WASM DSP kernel for Wave M4-A maglev transit acoustics (`TransitVoice`), preserving `<= 1e-6` float32 parity with the pure-TypeScript DSP path and automatic fallback when `WebAssembly` is disallowed or forced off.

## Changes

- **`packages/audio/src/transit/wasm/transit-kernel.wat` (`3,469 B` compiled, `0` WASM imports, `1` 64 KiB page):**
  - Synthesizes all 4 maglev transit stages inside a tight allocation-free `renderBlock(frames)` loop: smoothed bed envelopes + `airDensity` vacuum slew/early cutoff, 4-harmonic maglev traction synth + TPT SVF lowpass filter, XorShift32 slipstream crosswind + TPT SVF bandpass filter + constant-power bed panning, all 5 polyphonic cue triggers (`departure-chime`, `arrival-chime`, `tunnel-entry`, `rim-express`, `station-beacon`) with station pitch scaling across 8 SoA slots, pre-allocated dual tunnel feedback delay lines (`1,999` / `2,593` samples), denormal flushing, and mono/right===null downmixing.
  - Self-contained degree-11 quadrant-folded `sin` (`< 6e-8`) and Cody-Waite `exp_neg` (`< 1e-8`) with zero external imports.
- **`packages/audio/src/transit/wasm/build.ts` & `bytes.ts`:** Compiles `.wat` -> `.wasm` via `wat2wasm`, enforces `<= 4,096 B`, `WebAssembly.validate`, and zero WASM imports, and supports `--check`.
- **`packages/audio/src/transit/wasm/index.ts`:** Pure arithmetic `atob`-free Base64 decoder (`AudioWorkletGlobalScope`, `workerd`, worker, main-thread, and Node safe), synchronous `WebAssembly.Module` caching, zero-copy typed views into linear memory, and `setForceTransitVoiceTsFallback` / `resetTransitVoiceWasmCacheForTests` test hooks.
- **`packages/audio/src/transit/voice.ts`:** Shared zero-copy SoA trigger/delay buffers directly inside WASM linear memory when available, pre-allocated 128-frame views (`outL128` / `outR128`) so standard AudioWorklet quanta make zero allocations, seamless bidirectional state sync when toggling TS fallback, and pure-TS fallback untouched otherwise.
- **`packages/audio/src/transit/wasm.test.ts`:** Verifies `<= 4,096 B` zero-import module, `atob`-free decoding, fallback when `WebAssembly` is missing or forced off, `<= 1e-6` float32 parity across all 5 cues / 3 stations / panning / `mono` / `right===null` / mid-block vacuum / `44.1 kHz` + `5,120`-frame chunks, and `measureBudget` throughput under Rule-9 `10x` ceiling.

## Measurements & Verification

- `node packages/audio/src/transit/wasm/build.ts --check`: **`transit-kernel.wasm` = `3,469 bytes` (`<= 4,096 B`), `0` imports, bytes/TS match PASS**
- **Float32 Parity (`wasm.test.ts`):** **`maxAbsDiff = 5.960e-8`** (`<= 1e-6`) across all 5 cues, 3 station kinds, panning, `mono`, `right === null`, vacuum cutoff, and `5,120`-frame chunk
- **Throughput (`measureBudget`, `400x128` active ride + 3 polyphonic chimes + tunnel echo @ `48 kHz`):**
  - WASM: **`0.0133 ms/block`** (`raw 0.0133 ms`) vs TS **`0.0400 ms/block`** (`raw 0.0400 ms`) -> **`3.00x` speedup** (`factor = 1.00`, Rule-9 `< 2.5 ms` ceiling)
  - Existing `transit.test.ts` budget check: **`0.0192 ms/block`** (`factor = 1.00`, real budget `<= 0.25 ms`)
- `pnpm --filter @arcward/audio lint` (`biome check .`, `134` files): **PASS** (`0` errors, `0` warnings)
- `pnpm --filter @arcward/audio typecheck`: **PASS**
- `@arcward/audio` Node Vitest: **27/27 files, 170/170 tests PASS** (`1.64s`)
- `@arcward/web build`: **PASS** (`995ms`)
- `node tools/check/src/cli.ts`: **PASS**
