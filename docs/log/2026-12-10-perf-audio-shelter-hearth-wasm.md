# 2026-12-10 — WAT/WASM DSP Kernel for 23rd AudioWorklet `shelter-hearth` (`packages/audio/src/shelter-hearth/wasm/`)

**Agent / Model:** `m2-audio` (`[antigravity gemini-4-neon]`)
**Branch:** `antigravity/perf-audio-shelter-hearth-wasm`

## What changed
Added a zero-import, AudioWorklet-safe synchronous WAT/WASM DSP kernel (`<= 4,096 B`) for the live M5 `ShelterHearthEngine` (`arcward-shelter-hearth`, wired into `?flags=audio-director`):

1. **Zero-Import Static 1-Page WAT/WASM Kernel (`packages/audio/src/shelter-hearth/wasm/`):**
   - `shelter-hearth-kernel.wat` -> `shelter-hearth-kernel.wasm` (**`1,979 B <= 4,096 B`**), `0` WASM imports, static 1-page (64 KiB) linear memory (`0` `memory.grow` ops), built & verified by `build.ts` (`--check`) into `bytes.ts`.
   - Synthesizes all 5 layers in a single tight WASM loop: warm hearth ember glow bed (`TptSvf` LP + twin harmonic oscillators), fixed 6-voice SoA ember-pop pool aliased directly in WASM linear memory (zero per-block array copy), stereo enclosure-coupled muffled exterior storm/wind/rain LP, slow structural settling creak BP + LFO pulse, and harmonic-fifth beacon lantern resonance — plus exact `XorShift32`, 11th-degree quadrant-folded `f64` Taylor sine, `softClip`, `flushDenormal`, mono downmix, and peak tracking.
   - `runtime.ts`: pure-JS AudioWorklet-safe base64 decoder (zero `atob`/`Buffer`), lazy cached `WebAssembly.Module`, isolated per-engine `WebAssembly.Instance`, and `setShelterHearthWasmDisabledForTest` for parity/fallback testing.
2. **`ShelterHearthEngine` Integration (`packages/audio/src/shelter-hearth/engine.ts`):**
   - Seamlessly dispatches `renderBlock` through `renderChunk` (chunked `<= 256` frames, zero per-block heap allocations) with automatic mid-stream fallback to pure TypeScript if WASM is disabled or unavailable, plus additive `usingWasm` getter. Zero edits to `packages/audio/src/index.ts`, `public.ts`, or `packages/core`.

## Measurements & Checks
- `node packages/audio/src/shelter-hearth/wasm/build.ts --check`: **OK (`1,979 B <= 4,096 B`)**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/biome check packages/audio/src/shelter-hearth/`: **10 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/audio/tsconfig.json --noEmit`: **0 errors**
- `@arcward/audio` Node Vitest (`src/shelter-hearth/`, `src/worklets.test.ts`): **3/3 files, 10/10 PASS**
- **Differential Float32 Parity (`44.1/48/96 kHz`, all 5 layers, pops, mono, `reducedMotion`, `>256` chunks, mid-stream toggle, dual engines):** **`worstAbsDiff = 1.863e-9`** (`<= 1.000e-6`)
- **Rule-9 128-frame AudioWorklet CPU (`measureBudget`, all 5 layers + 6 ember voices active):** **`wasm = 6.23 us` (`norm = 0.00623 ms`) vs `ts = 23.62 us` (`3.79x speedup`, `factor = 1.00`, real budget `< 0.15 ms`)**
