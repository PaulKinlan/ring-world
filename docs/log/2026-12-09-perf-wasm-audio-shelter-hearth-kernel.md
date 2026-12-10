# Session Log — 2026-12-09: `@arcward/audio` `shelter-hearth` WAT/WASM Kernel (`#9850` Step 2)

Tool / model: `antigravity` (`gemini-flash-next`, `worldgen-terrain` swarm worker)
Branch: `antigravity/perf-wasm-audio-shelter-hearth-kernel`

## What Was Done

- Implemented a zero-import synchronous WAT/WASM DSP kernel in `packages/audio/src/shelter-hearth/wasm/`:
  - `shelter-hearth-kernel.wat` -> `shelter-hearth-kernel.wasm` (**`2,051` bytes `<= 4,096 B`**, `0` imports, fixed static 1-page linear memory = `65,536` bytes).
  - Exports `mem` and `renderBlock`, accelerating all per-sample DSP loops in `ShelterHearthEngine`: hearth ember glow (`hearthPhaseA`/`hearthPhaseB` + `emberLp` LP noise), 6-voice ember snap pool (`emberAmp`/`emberDecay`/`emberPhase`/`emberFreq`/`emberPan`), muffled exterior storm stereo `TptSvf` LPs (`stormLpL`/`stormLpR`), structural settling creaks (`creakLfoPhase` + `creakBp`), beacon lantern fifth (`beaconPhaseA`/`beaconPhaseB`/`beaconLfoPhase`), soft-clip, denormal flush, and peak tracking.
  - Added `packages/audio/src/shelter-hearth/wasm/build.ts` (`resolveWat2Wasm(): string | null` + absent-tool CI `--check`), generated `bytes.ts` (`SHELTER_HEARTH_KERNEL_WASM_B64`), and implemented `packages/audio/src/shelter-hearth/wasm/index.ts` with pure-JS `Int16Array(128)` `B64_LUT` decode (`AudioWorkletGlobalScope`-safe), isolated per-engine `WebAssembly.Instance`, and zero-alloc `outL128` / `outR128` views.
  - Integrated into `packages/audio/src/shelter-hearth/engine.ts` (`0` edits to `worklet.ts`, `start.ts`, `types.ts`, `public.ts`, `index.ts`, or `packages/core`), handling dynamic `stormCutoffHz` changes, stochastic `popProb` ember spawning, chunked block sizes `> 4096`, seamless mid-stream TypeScript fallback transitions, and exact `stats()` / `reset()` coherence.
  - Added `packages/audio/src/shelter-hearth/wasm/shelter-hearth.test.ts` verifying `2,051 B <= 4,096 B`, `0` imports, fixed 1-page memory (`mem.grow(1)` throws), `AudioWorklet`-safe `B64_LUT`, guarded `build.ts --check`, `<= 1e-6` Float32 parity across all material/vacuum/Option B/chunking/cutoff/dual-engine/fallback scenarios, and Rule-9 budgets.

## Measurements & Verification

- **WASM size:** `shelter-hearth-kernel.wasm` = **`2,051` bytes** (`<= 4,096 B`), `0` imports, `1` static page (`65,536 B`).
- **Standalone Node v25.3.0 V8-JIT (`128`-sample block, `80,000` iterations):**
  - Cozy timber hearth + muffled storm + beacon + embers: **`4.26 us/blk`** WASM vs **`15.87 us/blk`** TS (**`3.73x`**).
- **Parity:** max channel diff `<= 1.490e-8` (`<< 1e-6`) across 2,000-block runs (`creakDiff = 0`).
