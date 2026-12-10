# Session Log — 2026-12-09: `@arcward/audio` `unified-worklet` WAT/WASM Kernel (`#9850` Step 3)

Tool / model: `antigravity` (`gemini-flash-next`, `worldgen-terrain` swarm worker)
Branch: `antigravity/perf-wasm-audio-unified-worklet-kernel`

## What Was Done

- Implemented a zero-import synchronous WAT/WASM DSP kernel in `packages/audio/src/unified-worklet/wasm/`:
  - `unified-worklet-kernel.wat` -> `unified-worklet-kernel.wasm` (**`3,075` bytes `<= 4,096 B`**, `0` imports, fixed static 1-page linear memory = `65,536` bytes).
  - Exports `mem` and `processBlock`, accelerating all sample-level continuous beds (`pink0..2`, stereo gust wind LP, fifth ambient pad, dual-stage surf/water LP/BP + constant-power pan), the 64-slot SoA polyphonic cue voice pool (`chime`, `echo`, `drip`, `footstep`, `cairn`, `sting`), and C1 soft-knee master limiting (`SOFT_KNEE = 0.72`, `PEAK_CEILING = 0.94`) with in-range `[0, 2*pi)` fast-guarded trigonometric evaluation.
  - Added `packages/audio/src/unified-worklet/wasm/build.ts` (`resolveWat2Wasm(): string | null` + absent-tool CI `--check`), generated `bytes.ts` (`UNIFIED_WORKLET_KERNEL_WASM_B64`), and implemented `packages/audio/src/unified-worklet/wasm/index.ts` with pure-JS `Int16Array(128)` `B64_LUT` decode (`AudioWorkletGlobalScope`-safe), isolated per-mixer `WebAssembly.Instance`, and zero-alloc `outL128` / `outR128` output views.
  - Integrated into `packages/audio/src/unified-worklet/voice.ts` (`0` edits to `worklet.ts`, `start.ts`, `shared.ts`, `types.ts`, `public.ts`, `index.ts`, or `packages/core`), hosting SoA pool TypedArrays inside WASM linear memory, preserving priority/energy stealing, `low`/`high` tier downshift release, oversized `> 4096` block fallback, and seamless mid-stream TS fallback synchronization.
  - Added `packages/audio/src/unified-worklet/wasm/unified-worklet.test.ts` validating `3,075 B <= 4,096 B`, `0` imports, fixed 1-page memory (`mem.grow(1)` throws), `AudioWorklet`-safe `B64_LUT`, guarded `build.ts --check`, `<= 1e-6` Float32 parity across all voice kinds, stealing, tier downshift, mono, limiter saturation, `4200`-frame blocks, dual mixers, and TS fallback, plus Rule-9 budgets.

## Measurements & Verification

- **WASM size:** `unified-worklet-kernel.wasm` = **`3,075` bytes** (`<= 4,096 B`), `0` imports, `1` static page (`65,536 B`).
- **Standalone Node v25.3.0 V8-JIT (`128`-sample block):**
  - Beds only (`0` voices): **`4.06 us/blk`** WASM vs **`6.65 us/blk`** TS (**`1.63x`**)
  - Mixed beds + `32` voices (`low` tier): **`32.39 us/blk`** WASM vs **`66.53 us/blk`** TS (**`2.05x`**)
  - Mixed beds + `64` voices (`high` tier): **`60.31 us/blk`** WASM vs **`119.76 us/blk`** TS (**`1.99x`**)
- **Parity:** max channel diff `<= 1.788e-7` (`<< 1e-6`).
