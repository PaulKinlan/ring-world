# 2026-12-14 — Perf: port SoundscapeVoice DSP loop to Fixed-Width v128 SIMD WAT kernel (#6089)

**Owner:** `[antigravity hydrogen-l-tf-high]`
**Issue:** #6089 · refs #5376
**Branch:** `antigravity/perf-6089-soundscape-simd-wat`

## Summary

Ported `SoundscapeVoice`'s 7 continuous dry DSP layers and grain synthesizers into a standalone Fixed-Width `v128` SIMD WAT kernel (`packages/audio/src/soundscape/wasm/soundscape-kernel.wat` -> `soundscape-kernel.wasm`, **3,168 B** raw, `0` imports, bounded `(memory (export "mem") 1 1)`, no Relaxed SIMD), and switched `SoundscapeVoice` cave reverberation from 4,096 per-sample `CaveReverb.processSample()` calls to zero-allocation chunked `CaveReverb.processBlock()` execution.

### Key changes
- `packages/audio/src/soundscape/wasm/soundscape-kernel.wat` + `build.ts` + `bytes.ts` + `soundscape-kernel.wasm`:
  - 3x `i32x4` Xorshift32 noise generators (10 continuous noise lanes stepped in vector registers).
  - 4x `f32x4` TPT-SVF quads (`[shearBandA, shearBandB, shearWidthBand, wfLowBand]`, `[hissL, hissR, foliageBandL, foliageBandR]`, `[wfHighL, wfHighR, craftBandL, craftBandR]`, `[craftSubBand]`).
  - `f32x4` gain smoothing vectors (`gain0..3` -> `tgt0..3`), daylight LPF + scaling, 4-slot FM biome-chorus SIMD pool (`$sin4_rad` + raised-cosine attack + exponential decay), 4-slot water-drip SIMD pool, and `[7/6]` Padé `$flushTanh` soft limiter when reverb is inactive.
- `packages/audio/src/soundscape/wasm/runtime.ts` + `index.ts`:
  - Shared `createCachedWasmKernel` synchronous module loader, memory offsets, `setWasmSvfCoeff` / `resetWasmSvfState`, `writeSoundscapeBlockParams`, and `setSoundscapeVoiceWasmDisabledForTest` test/bench toggle.
- `packages/audio/src/soundscape/reverb.ts`:
  - Added `willProcess(wetMix)` helper so callers can determine whether `processBlock` applies wet processing and `tanh` clamping vs early-returning.
- `packages/audio/src/soundscape/voice.ts`:
  - Added `#renderWasm(...)` chunked path respecting exact `#nextDripSamples` / `#nextChorusSamples` spawn timing and `128`-frame sub-chunking during cave wet transitions, keeping the pure-TS path intact for parity tests and fallback toggling (`voice.ts` at 1,288 LOC <= 1,314 allowlist cap).
- `packages/audio/src/dsp-core.bench.ts` + `packages/audio/src/soundscape/wasm/wasm.test.ts`:
  - Wired `setSoundscapeVoiceWasmDisabledForTest` into the `soundscape` pure-TS vs WASM benchmark toggle; added binary/WAT parity, 7-layer RMS/peak/stereo/mono parity, non-finite/negative guard, and `375x128f` budget tests.

## Measurements (`--filter dsp-core`, pure Node `bench:logic`)

- **WASM binary & init:** `3,168 bytes` (`<= 4,096 B`), `0` imports, `65,536 B` bounded linear memory, synchronous compile+init **`0.074 ms`**.
- **Baseline (`origin/main@7ac626387`) vs This PR (`324cbc3ab`):**
  - `core-dsp [4096f block]: soundscape`:
    - Before (TS loop + `CaveReverb.processSample`): `3.861 ms` pure-TS vs `3.406 ms` WASM (`1.13x`, `TIE_OVERLAP`)
    - After (`soundscape-kernel.wasm` + `CaveReverb.processBlock`): `3.77 ms` pure-TS vs **`262.54 us`** WASM (`14.36x` vs pure-TS, `WASM_WINS`; **`12.97x`** speedup vs `origin/main` WASM)
  - `core-dsp [128f @ 48kHz]: soundscape`:
    - Before: `113.33 us` pure-TS vs `104.56 us` WASM (`1.08x`, `TIE_OVERLAP`)
    - After: `118.54 us` pure-TS vs **`15.83 us`** WASM (`7.49x` vs pure-TS, `WASM_WINS`; **`6.61x`** speedup vs `origin/main` WASM)
  - Unit `measureBudget` (`375 x 128f`, 1 s @ 48 kHz full-load): `4.059 ms` (`0.0108 ms` / 128f quantum vs `< 0.25 ms` budget) vs `18.680 ms` pure-TS (`4.60x`).

## Verification

- `ARCWARD_NODE_ONLY=1 pnpm --filter @arcward/audio exec vitest run --project node src/soundscape src/mix-audit.test.ts`: 9 files, 51 tests passed; `wasm.test.ts` 7/7 tests passed.
- Pending Stage 1 off-GPU full check (`pnpm check --strict --browser=none`) and Stage 2 Chromium gate (`[chromium-slot]`).
