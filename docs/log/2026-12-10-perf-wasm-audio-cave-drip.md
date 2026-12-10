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
  - `biome check` (`10` files clean), `--repeats 10` on `cave-drip.test.ts` + `wasm.test.ts` (`2/2` files PASS), `HYGIENE_CLEAN=0`, `IP_CLEAN=0`.
  - `pnpm check --browser=none --no-shared-browser`: `pnpm check passed on d066a9fd1 in 12 s` (`@arcward/audio:test:node` `94/94` files / `544/544` tests). A first run on the same SHA failed with `8` unrelated `@arcward/audio` WASM tests + `1` `@arcward/web` test timing out at ~160 s each under heavy host contention (other agents' checks running in parallel); the clean re-run with no code changes passed in `12 s`.
- **Full `pnpm check` (`[gpu-lock]`, `pnpm install --frozen-lockfile --prefer-offline`):**
  - Merged `origin/main` (`f2fb2d3a7`, incl. `#4725` hotfix, `#4714` `redwood-canopy`, `#4715` `aurora-choir`); `0` edits to `packages/audio/src/cave-drip/` vs Part-1 PASS `d066a9fd1`.
  - `build.ts --check`: `OK: cave-drip-kernel.wasm (2239 B <= 4096 B) and bytes.ts match cave-drip-kernel.wat`.
  - Uncached **`pnpm check passed on d382bde31 in 27 s`**: `17/17` repo checks (`2.9 s`); `7/7` affected tasks (`16.0 s`): `@arcward/audio:test:node` **`96/96` files / `554/554` tests**, `@arcward/web:test:node` **`268/268` / `1,527/1,527`**, `@arcward/web:build` pass; `@arcward/audio:test:browser` **`14/14` files / `32/32` tests** in `6.5 s`.
  - In this run: `maxAbsDiff = 0.000e+0`; 128-frame block WASM `raw = 0.00748 ms` (`norm = 0.00720 ms`) vs TS `0.03318 ms` (`4.43x`, `runner = 1.78x`).
