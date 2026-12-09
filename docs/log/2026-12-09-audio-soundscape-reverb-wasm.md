# 2026-12-09 — `perf(audio/soundscape)`: `2,348 B` Zero-Import WAT/WASM 4-Channel Hadamard FDN `CaveReverb` Kernel

- **Agent:** `[antigravity gemini-flash-next]` (`@render-trees`)
- **Branch:** `antigravity/perf-audio-soundscape-reverb-wasm`
- **Issue:** `Refs #178, #1555` (AudioWorklet Soundscape `CaveReverb` DSP perf, per `#4594` / `#4647`)

## Summary

Built a hand-written **`2,348 B` (`<= 4,096 B`)** zero-import synchronous WAT/WASM DSP kernel (`packages/audio/src/soundscape/wasm/*`) accelerating `CaveReverb` (`packages/audio/src/soundscape/reverb.ts`) across both `processBlock()` (`375` `128`-frame AudioWorklet render quanta/sec and arbitrary large buffers) and `processSample()`, with zero runtime heap allocations, pure-TS fallback when `WebAssembly` is disabled or unavailable (`AudioWorkletGlobalScope` + `workerd` safe), and **`1.490e-8`** (`<= 1e-6`) float32 parity across impulse, RT60, canyon slapback, Builders' Hall metallic resonance, mono collapse, wet->dry draining, edge sample rates, and denormal edges. Zero edits to `packages/audio/src/index.ts`, `packages/audio/src/soundscape/public.ts`, `packages/core`, `.github/workflows/**`, or `pnpm-lock.yaml`.

## Changes

- **`packages/audio/src/soundscape/wasm/reverb-kernel.wat`** (+ compiled `reverb-kernel.wasm` **`2,348 B`**, `build.ts`, `bytes.ts`, `index.ts`):
  - Fixed `2`-page (`128 KiB`, `0` growth) linear memory holding the packed `f32` 4-channel FDN delay pool in Page 0 (`<= 15,360` floats `< 64 KB`, directly aliased by `CaveReverb.#pool`), scalar state registers (`outL`, `outR`, `wet`, `tailActive`) + `4,096`-frame stereo `f32` chunk buffers in Page 1.
  - Exports `init`, `reset`, `setParams`, `stepSample`, and `processBlock` with zero host imports; implements `f64` range-reduced Cody-Waite `exp`/`tanh`, exact `1e-20` denormal flushing, `0.5 * H4` Hadamard orthogonal mixing, non-finite input sanitization, and mid-block dry-drain reset parity.
  - Pure-JS base64 decoder fallback (safe without `atob`/`Buffer`), shared cached `WebAssembly.Module`, and `setCaveReverbWasmDisabledForTest` / `isCaveReverbWasmActive` test controls.
- **`packages/audio/src/soundscape/reverb.ts`**:
  - Backs `CaveReverb` synchronously via `createCaveReverbWasmInstance()` (transparently falling back to pure TS when unavailable/disabled), aliasing `#pool` onto WASM Page 0 and adding pre-allocated `#q128L`/`#q128R` `128`-frame quantum buffer views plus split chunked copy loops for zero runtime allocations.
- **`packages/audio/src/soundscape/wasm/wasm.test.ts`** & **`packages/audio/src/soundscape/reverb.test.ts`**:
  - Tests `<= 4,096 B` binary cap, zero imports, `bytes.ts` parity, `build.ts --check` parity with `.wat`, pure-TS fallback toggle, `<= 1e-6` parity across `44.1 / 48 / 96 / 192 kHz`, `right === null`, `NaN`/`Inf`, extreme drives, subnormal flushing, and Rule-9 constant `10x` CI budget (`25.0 ms` cap for `2.5 ms` real 1-second 48 kHz reverb budget).

## Verification & Measurements

- **Binary & Parity (`src/soundscape/wasm/wasm.test.ts` + `src/soundscape/reverb.test.ts`):**
  - `reverb-kernel.wasm`: **`2,348 bytes`** (`<= 4,096 B`), `0` host imports, `node src/soundscape/wasm/build.ts --check` PASS.
  - **Parity `maxDiff` across `5` full-sweep multi-chunk scenarios:** **`1.490e-8`** (`<= 1e-6`).
  - **Throughput (`measureBudget`, `48 kHz`, `1s` = `48,000` stereo frames):**
    - `375 x 128`-frame AudioWorklet blocks: **WASM `0.783 ms`** vs TS `4.679 ms` (**`5.98x` faster**)
    - Single `48,000`-frame block: **WASM `1.806 ms`** vs TS `5.688 ms` (**`3.15x` faster**)
    - `SoundscapeVoice` 128-frame stereo quantum (`src/soundscape/voice.test.ts`): `0.0258 ms` (`< 0.25 ms` budget)
- **Post-edit Checks:**
  - `pnpm exec biome check` (`6` owned files): PASS (`0` issues)
  - `node packages/audio/src/soundscape/wasm/build.ts --check`: PASS (`reverb-kernel.wasm: 2348 bytes <= 4096`)
  - `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
  - `pnpm turbo run typecheck lint --affected`: PASS (`10/10` across `@arcward/{audio,render,sim,worldgen,web}`)
  - `pnpm --filter @arcward/audio exec vitest run --project node`: PASS (`27/27` files, `170/170` tests)
  - `pnpm --filter @arcward/web exec vitest run --project node`: PASS (`115/115` files, `523/523` tests)
  - `pnpm --filter @arcward/web build`: PASS (`1.89s`)
