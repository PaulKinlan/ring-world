# 2026-12-10 — Pure Hand-Written WAT/WASM AudioWorklet DSP Kernel for `packages/audio/src/excavation-bed/`

**Tool / Model:** `[antigravity gemini-4-neon-high]` (`@light`)
**Branch:** `antigravity/perf-wasm-audio-excavation-bed`

## What changed

Strict 9-file scope inside `packages/audio/src/excavation-bed/` + `docs/log/` (`0` edits to `packages/audio/src/index.ts`, `packages/audio/src/workbench.test.ts`, other audio modules, `packages/core`, `apps/web`, `README.md`, or `pnpm-lock.yaml`):

1. **`packages/audio/src/excavation-bed/wasm/excavation-bed-kernel.wat`**
   - Hand-written zero-import WAT AudioWorklet DSP kernel (`(memory (export "mem") 1 1)`, static 1-page `65,536 B` memory, `0` `memory.grow`, exports `mem` & `renderBlock`).
   - Implements bit-exact `xorshift32` stereo noise (`rngL` / `rngR`, skipping `rngR` on `monoAudio`), 45 ms per-sample envelope smoothing (`crunch`, `dust`, `solid`, `alloy`, `masterGain`), stereo TPT SVF crunch & airborne-dust bandpass filters, high-accuracy radian sine (`|err| < 7e-10` vs `Math.sin`) for solid-conducted tool vibration & builder-alloy fifth shimmer, fixed 4-voice fracture burst & Option B glass-bay guard ping pool with precomputed per-voice TPT SVF coefficients (`a1, a2, a3`), C1 soft-clipper (`knee = 0.85`, `headroom = 0.14`, NaN/Inf -> `0`), bit-identical `monoAudio` fold-down, peak tracking, chunk clamping (`[0, 4096]`), and end-of-block `flushDenormal` (`<= 1e-20` -> `0`).
2. **`packages/audio/src/excavation-bed/wasm/{build.ts,excavation-bed-kernel.wasm,bytes.ts}`**
   - Deterministic `wat2wasm` build & `--check` verifier enforcing `<= 4,096 B` sync cap, `WebAssembly.validate`, and `0` imports.
   - Compiled binary: **`2,517 B <= 4,096 B`**.
3. **`packages/audio/src/excavation-bed/wasm/index.ts`**
   - Lazy synchronous WASM runtime using pure-JS `AudioWorkletGlobalScope`-safe `B64_LUT` decoder (`0` runtime `atob`/`Buffer`), pre-allocated typed-array views (`stateF64`, `stateI32`, `voiceI32`, `voiceF64`, `outL128`/`outR128`, `outL4096`/`outR4096`), zero-alloc `copyOutputs`, and automatic pure-TS fallback when `WebAssembly` is unavailable, throws, or is disabled via `setExcavationBedWasmEnabled(false)`.
4. **`packages/audio/src/excavation-bed/{engine.ts,public.ts}`**
   - Pre-warms static WASM kernel in `ExcavationBedEngine` constructor (`0` hot-loop `Float32Array` allocations).
   - Preserves exact `0.0000` idle silence fast-path and transparently dispatches active blocks to WASM in `<= 4,096`-frame chunks (`#renderWasm`) with full state sync for interleaved engines and mid-stream WASM <-> TS toggles.
   - Re-exports `isExcavationBedWasmAvailable`, `isExcavationBedWasmEnabled`, and `setExcavationBedWasmEnabled` from `public.ts` (automatically exported by `packages/audio/src/index.ts:20` with `0` edits to `index.ts`).
5. **`packages/audio/src/excavation-bed/wasm.test.ts`**
   - Verifies binary invariants (`2,517 B <= 4,096 B`, `0` imports, static 1-page memory, `0` `memory.grow`, pure-JS decode, bit-exact `wat2wasm`), `< 1e-6` differential parity across all 4 strata + vacuum + overdrive + 4 active voices + glass-guard + mono + `5,000`-frame multi-chunk + shared buffer `outR === outL`, exact `0.0000` idle silence, chunk clamping, interleaved engine isolation, mid-stream toggles, missing/throwing `WebAssembly` fallback, `0` `Float32Array` allocations, and Rule-9 128-frame AudioWorklet CPU speedup.

## Verification & Measurements (Node v25.3.0, Apple Silicon, 48 kHz)

- **`build.ts --check`:** `OK: excavation-bed-kernel.wasm (2517 B <= 4096 B) and bytes.ts match excavation-bed-kernel.wat`
- **Biome lint (`src/excavation-bed/`):** `10` files clean (`0` errors, `0` warnings).
- **Typecheck (`@arcward/audio`):** `tsc --noEmit` PASS (`0` errors).
- **Targeted `--repeats 10` (`excavation-bed.test.ts` + `wasm.test.ts`):** `2/2` files, `8/8` tests ×11 runs PASS in `2.81 s`.
  - Differential Float32 parity across all strata/modes/bursts/5,000-frame multi-chunk/shared buffer: **`maxAbsDiff = 5.960e-8`** (`< 1e-6`).
  - `excavation-bed.test.ts` 128-frame CPU (`F32Proxy` `0` allocs): **`raw = 0.0027–0.0035 ms/block`** (`norm = 0.0027–0.0035 ms`, `factor = 1.00`, budget `< 0.04 ms`).
  - `wasm.test.ts` 128-frame 4-voice stress (7 rounds × 400 blocks, `measureBudget`):
    - **WASM:** `0.0089–0.0097 ms/block` (`norm = 0.0046–0.0097 ms`, real budget `<= 0.05 ms`, Rule-9 `10x` CI cap `0.50 ms`)
    - **TS:** `0.0203–0.0212 ms/block`
    - **Speedup:** **`2.13x–2.29x`**
- **Off-GPU `pnpm check --browser=none --no-shared-browser`:** PASS in `16 s` (`17/17` repo checks `3.4 s` incl. `wasm-budget`, `exports`, `perf-now`, `test-hygiene`; `7/7` affected tasks `11.1 s`: `@arcward/audio:lint` `449` clean, `@arcward/audio:typecheck` PASS, `@arcward/audio:test:node` `94/94` files / `544/544` tests, `@arcward/web:test:node` `266/266` files / `1,515/1,515` tests, `@arcward/web:build` PASS; `PATH_LEAK=0`, `IP_LEAK=0`). Full GPU `pnpm check` (including `@arcward/audio:test:browser`) will run under `[gpu-lock]` before marking ready for merge.
