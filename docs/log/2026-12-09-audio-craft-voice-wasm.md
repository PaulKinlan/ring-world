# Session log: 2026-12-09 @arcward/audio CraftAudioVoice WAT/WASM DSP kernel

**Agent:** `[antigravity gemini-flash-next]` (swarm worker `light`)  
**Branch:** `antigravity/perf-audio-craft-voice-wasm` (branched from `origin/main` at `8a715c5f`)  
**Task:** `#4875` (`Refs #736`, `@arcward/audio` `CraftAudioVoice` zero-import WAT/WASM kernel; `0` Mac GPU held)

## What changed

- **`packages/audio/src/craft/wasm/craft-kernel.wat` & `craft-kernel.wasm` (`3,047 B <= 4,096 B`, `0` imports, `1` 64 KiB page):**
  - Exported `mem` and `renderBlock(count, flags)` implementing the `flycycle`, `ship`, and `suit` inner DSP sample loops, `XorShift32` noise generator, 3 Zavalishin TPT SVF filters (`engine`, `slip`, `hull`), boost chord swells, constant-power stereo panning / mono collapse, soft-limit ceiling (`0.72`), peak level tracking, and block-boundary denormal flushing (`<= 1e-20`).
  - Uses per-128-sample sub-block complex phasor rotation re-anchored from exact `f64` phases via 3-term Cody-Waite PI/2 reduction + degree-9/10 Estrin polynomials so the inner loop executes with zero per-sample trig or limiter calls and `<= 1e-6` Float32 parity.
- **`packages/audio/src/craft/wasm/build.ts` & `bytes.ts`:**
  - Compiles `.wat -> .wasm` via `wat2wasm`, validates via `WebAssembly.validate`, enforces the `<= 4,096 B` synchronous cap, and checks committed artifacts via `--check`.
- **`packages/audio/src/craft/wasm/index.ts`:**
  - Pure-JS `atob`-free base64 decoder (`decodeCraftWasmBase64`, safe in `AudioWorkletGlobalScope`), cached singleton `WebAssembly.Module`/`Instance` with pre-sliced `outL128`/`outR128`/`outL`/`outR` views, clean `WebAssembly`-missing fallback, and `setForceCraftTsFallback`/`resetCraftAudioWasmForTests` test helpers.
- **`packages/audio/src/craft/voice.ts`:**
  - Routes `CraftAudioVoice.render()` active blocks through `getCraftAudioWasmKernel()` with `4,096`-frame chunking and zero-allocation buffer copies (`outL128`/`outR128` `.set()`, `outL`/`outR` `.set()`, scalar copy for arbitrary odd sizes), syncing all mutable filter/phase/RNG state back cleanly for seamless mid-stream TS fallback switching.
- **`packages/audio/src/craft/wasm.test.ts`:**
  - Verifies `.wasm` byte exactness (`<= 4,096 B`, `0` imports, `build.ts --check`), `atob`-free decoding, missing-`WebAssembly` fallback, `<= 1e-6` Float32 parity across `500` x `128` blocks (all tiers, vacuum, decay), `5,000`-frame chunked `@480 Hz`/`@96 kHz` renders, mono `right === null` (`193` samples), dual interleaved voice isolation, mid-stream TS toggle, and `@arcward/perfkit` `measureBudget` (`2.38 us/blk` normalized, `< 10 us` budget, Rule-9 `10x` ceiling `0.10 ms`).

## Measurements & verification

- **WASM module size & imports:** `node packages/audio/src/craft/wasm/build.ts --check` -> `craft-kernel.wasm: 3047 bytes (<= 4096)`, `0` imports.
- **ABBA Node v25 benchmark (`40,000 x 128` blocks @ `48 kHz`, `4` interleaved pairs = `8` runs/condition):**
  - `flycycle+cruise`: TS `7.591 us/blk` -> WASM `1.664 us/blk` (**`4.56x`**)
  - `flycycle+boost`: TS `13.249 us/blk` -> WASM `1.900 us/blk` (**`6.97x`**)
  - `ship+boost`: TS `12.725 us/blk` -> WASM `2.003 us/blk` (**`6.35x`**)
  - `suit+dash`: TS `12.020 us/blk` -> WASM `1.972 us/blk` (**`6.10x`**)
- **`@arcward/perfkit` `measureBudget`:**
  - `src/craft/craft.test.ts`: `3.68 us` normalized (`factor=1.00x`, budget `100 us`).
  - `src/craft/wasm.test.ts`: `2.38 us` normalized (`factor=1.00x`, budget `10 us`, `10x` ceiling `0.10 ms`).
- **Checks after final edit:**
  - `pnpm exec biome check packages/audio/src/craft`: `11` files (`0` fixes).
  - `pnpm --filter @arcward/audio exec tsc --noEmit`: PASS.
  - `pnpm --filter @arcward/audio exec vitest run --project node`: `27/27` files, `175/175` tests PASS.
  - `pnpm exec turbo run typecheck lint --affected`: `Tasks: 26 successful, 26 total`.
  - `pnpm --filter @arcward/web run build`: built in `831ms`.
  - `node tools/check/src/cli.ts`: `repo checks passed: layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`.
