# Session Log — 2026-12-09: `@arcward/audio` `maglev-transit` WAT/WASM Kernel (`#9850` Step 1)

Tool / model: `antigravity` (`gemini-flash-next`, `worldgen-terrain` swarm worker)
Branch: `antigravity/perf-wasm-audio-maglev-transit-kernel`

## What Was Done

- Implemented a zero-import synchronous WAT/WASM DSP kernel in `packages/audio/src/maglev-transit/wasm/`:
  - `maglev-transit-kernel.wat` -> `maglev-transit-kernel.wasm` (**`2,132` bytes `<= 4,096 B`**, `0` imports, fixed static 1-page linear memory = `65,536` bytes).
  - Exports `mem` and `renderBlock`, accelerating all 5 DSP voices & per-sample state updates in `TransitMaglevEngine`: coil hum (fundamental + 3rd harmonic), under-floor tube `TptSvf` bandpass + `XorShift32` noise + bulkhead pass-by whoosh, rim-wall stereo `TptSvf` wind shear, regenerative braking whine, and the 4-voice station brake-chime detent pool with soft-clip, denormal flush, peak tracking, and silent fast-path detection.
  - Added `packages/audio/src/maglev-transit/wasm/build.ts` (`resolveWat2Wasm(): string | null` + absent-tool CI `--check`), generated `bytes.ts` (`MAGLEV_TRANSIT_KERNEL_WASM_B64`), and implemented `packages/audio/src/maglev-transit/wasm/index.ts` with pure-JS `Int16Array(128)` `B64_LUT` decode (safe in `AudioWorkletGlobalScope`), isolated per-engine `WebAssembly.Instance`, and zero-alloc `outL128` / `outR128` output views.
  - Integrated into `packages/audio/src/maglev-transit/engine.ts` (`0` edits to `worklet.ts`, `start.ts`, `types.ts`, `public.ts`, `index.ts`, or `packages/core`), supporting arbitrary chunked block sizes `> 4096`, seamless mid-stream TypeScript fallback transitions, and exact `stats()` / `reset()` state coherence.
  - Added `packages/audio/src/maglev-transit/wasm/maglev-transit.test.ts` validating `2,132 B <= 4,096 B`, `0` imports, fixed 1-page memory (`mem.grow(1)` throws), `AudioWorklet`-safe `B64_LUT` decode, guarded `build.ts --check`, `<= 1e-6` Float32 parity across all modes/detents/mono/`4200`-frame chunking/vacuum transitions/dual engines/fallback, and Rule-9 budgets.

## Measurements & Verification

- **WASM size:** `maglev-transit-kernel.wasm` = **`2,132` bytes** (`<= 4,096 B`), `0` imports, `1` static page (`65,536 B`).
- **Standalone Node v25.3.0 V8-JIT (`128`-sample block, `80,000` iterations):**
  - `under-floor-tube` cruise: **`7.63 us/blk`** WASM vs **`23.61 us/blk`** TS (**`3.09x`**)
  - `rim-wall` wind + brake: **`6.85 us/blk`** WASM vs **`23.26 us/blk`** TS (**`3.40x`**)
- **Vitest `measureBudget` (`maglev-transit.test.ts`, real budget `< 0.04 ms/blk`, Rule-9 CI `10x` limit `0.40 ms/blk`):** verified cleanly well under budget (exact run telemetry printed in test run).
- **Parity:** max channel diff `<= 1.490e-8` (`<< 1e-6`).
