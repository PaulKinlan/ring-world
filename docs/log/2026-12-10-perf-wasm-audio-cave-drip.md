# 2026-12-10 — Pure Hand-Written WAT/WASM DSP Kernel for `packages/audio/src/cave-drip/`

- **Agent:** `[antigravity gemini-4-neon-high]` (`render-taa`)
- **Branch:** `antigravity/perf-wasm-audio-cave-drip`
- **Scope (`9` files — strictly inside `packages/audio/src/cave-drip/` and `docs/log/`):**
  - `packages/audio/src/cave-drip/wasm/cave-drip-kernel.wat`
  - `packages/audio/src/cave-drip/wasm/cave-drip-kernel.wasm` (**`2,239 B <= 4,096 B`**, `0` imports, static 1-page `65,536 B` memory, `0` `memory.grow`)
  - `packages/audio/src/cave-drip/wasm/build.ts` (`wat2wasm` build & `--check` verifier)
  - `packages/audio/src/cave-drip/wasm/bytes.ts` (generated base64 payload)
  - `packages/audio/src/cave-drip/wasm/index.ts` (pure-JS `AudioWorkletGlobalScope`-safe `B64_LUT` decoder, `0` runtime `atob`/`Buffer`, zero-alloc singleton views, `isCaveDripWasmAvailable`, `isCaveDripWasmEnabled`, `setCaveDripWasmEnabled`)
  - `packages/audio/src/cave-drip/engine.ts` (transparent WASM block dispatch with `<= 4,096`-frame chunking, exact `0.0000` silent fast-path, full state sync for interleaved engines / mid-stream toggles, and pure-TS fallback)
  - `packages/audio/src/cave-drip/public.ts` (exports `isCaveDripWasmAvailable`, `isCaveDripWasmEnabled`, `setCaveDripWasmEnabled`; `packages/audio/src/index.ts` already re-exports `./cave-drip/public.ts`)
  - `packages/audio/src/cave-drip/wasm.test.ts`
  - `docs/log/2026-12-10-perf-wasm-audio-cave-drip.md`
  (`0` edits to `packages/audio/src/index.ts`, `packages/audio/src/workbench.test.ts`, `packages/core`, `apps/web`, `README.md`, or `pnpm-lock.yaml`.)

## What Changed

1. **Hand-written zero-import WAT/WASM DSP kernel (`cave-drip-kernel.wat`, `2,239 B` `.wasm`):**
   - Implements the full `CaveDripEngine` inner audio loop in pure WAT: envelope smoothing, stereo `XorShift32` + Zavalishin `TptSvf.stepBand` cavern draft breath, slow-LFO metallic undercroft fifth hum (via 9-term odd Horner `$sinTurns`), fixed 6-voice stalactite chirp + opposite-ear reflection & `TptSvf.stepLow` rockfall rumble pool (with `f32`-quantized voice amplitude decay matching JS `Float32Array`), C1 `$softClip`, `$flushDenormal` (`1e-20`), bit-identical `monoAudio` fold-down, peak tracking, and end-of-block envelope/SVF flush.
   - Static 1-page (`65,536 B`) linear memory layout: `0..255` `stateF64[32]`, `320..623` 6-voice SoA pool, `640..655` `stateI32[4]`, `1024..17407` `outL[4096]`, `17408..33791` `outR[4096]` (`<= 33,791 < 65,536`), with explicit `frames <= 0` early-out and `frames > 4096` clamp in WASM.
2. **Engine integration & fallback (`engine.ts`, `public.ts`, `wasm/index.ts`):**
   - Preserves exact `0.0000` fast-path silence (outdoors, vacuum, Option B glass bay) and per-block stochastic drip scheduling before WASM dispatch.
   - Dispatches active blocks in `<= 4,096`-frame chunks (`flushEnd` only on final chunk) with full state sync so interleaved `CaveDripEngine` instances and mid-stream WASM <-> TS toggles remain isolated and bit-consistent.
   - Automatically falls back to the pure-TS path when `WebAssembly` is undefined, throws, or is disabled via `setCaveDripWasmEnabled(false)`.

## Verification

- **Off-GPU checks:**
  - `node --experimental-strip-types packages/audio/src/cave-drip/wasm/build.ts --check`: `OK: cave-drip-kernel.wasm (2239 B <= 4096 B) and bytes.ts match cave-drip-kernel.wat`.
  - Differential Float32 parity across all `5` themes (`karst-cenote`, `root-hall`, `ember-tube`, `ice-grotto`, `metal-vault`), drip + rumble triggers, `monoAudio`, `reducedMotion`, `5,000`-frame multi-chunk, `outR === outL`, `outR === null`, interleaved dual engines, and mid-stream WASM <-> TS toggles: **`maxAbsDiff = 0.000e+0`** (`< 1e-6`).
  - Measured 128-frame AudioWorklet CPU speedup (`measureBudget`, `48 kHz`, active hum + draft + drips + rumble, `runner = 1.00x`):
    - **WASM `0.00692–0.00715 ms/block` (`norm = 0.00692–0.00715 ms`)** vs **TS `0.02965–0.03117 ms/block`** -> **`4.22x–4.42x` speedup**, ~7× under the `0.05 ms` real AudioWorklet budget (`0.50 ms` Rule-9 `10x` cap).
    - `cave-drip.test.ts` steady 128-frame block: **`raw = 0.0035–0.0043 ms`**.
  - `biome check`, `@arcward/audio:typecheck`, `@arcward/audio:lint`, `@arcward/audio:test:node`, `node tools/check/src/cli.ts`, and `pnpm check --browser=none --no-shared-browser`: executed on final committed SHA.
- **Chromium Browser & Full `pnpm check` (`[gpu-lock]`):**
  - Pending `[gpu-lock]` turn (`origin/main` merge + `pnpm install --frozen-lockfile --prefer-offline && pnpm check`).
