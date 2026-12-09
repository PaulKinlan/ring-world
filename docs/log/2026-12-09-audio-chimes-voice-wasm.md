# 2026-12-09 — `perf(audio/chimes)`: `1,347 B` Zero-Import WAT/WASM 5-Tube Modal `ChimeVoice` Kernel

- **Agent:** `[antigravity gemini-flash-next]` (`@render-trees`)
- **Branch:** `antigravity/perf-audio-chimes-voice-wasm`
- **Issue:** `Refs #194, #1694` (Procedural Wind Chimes AudioWorklet DSP, per `#4660`)

## Summary

Built a hand-written **`1,347 B` (`<= 4,096 B`)** zero-import synchronous WAT/WASM DSP kernel (`packages/audio/src/chimes/wasm/*`) accelerating `ChimeVoice` (`packages/audio/src/chimes/voice.ts`, `5` fundamental + `5` overtone 2-pole modal resonators, `48 kHz` AudioWorklet synthesis) with zero runtime heap allocations, pure-TS fallback when `WebAssembly` is absent/disabled (`AudioWorkletGlobalScope` + `workerd` safe), and **`0.000e+0` bit-exact** (`<= 1e-6`) parity across all `4` scales × `4` materials, stereo pan, mono collapse, `right === null`, multi-chunk blocks, and denormal edges. Zero edits to `packages/audio/src/index.ts`, `packages/audio/src/chimes/public.ts`, `packages/audio/src/chimes/chimes.test.ts`, `packages/core`, `.github/workflows/**`, or `pnpm-lock.yaml`.

## Changes

- **`packages/audio/src/chimes/wasm/chime-kernel.wat`** (+ compiled `chime-kernel.wasm` **`1,347 B`**, `build.ts`, `bytes.ts`, `index.ts`):
  - Fixed `1`-page (`64 KiB`, `0` growth) linear memory holding the `10 × f64[5]` modal filter coefficient/history bank (`0..399`, directly aliased by `ChimeVoice`), `2 × f32[5]` equal-power pan gains (`400..439`), scalar telemetry (`512..528`), and `4,096`-frame L/R `f32` audio output buffers (`1024..33791`).
  - Exports `init`, `syncMeta`, and `renderBlock` implementing bit-exact `XorShift32` strike scheduling, `Math.round` interval computation, `5`-tube fundamental+overtone recurrence, soft peak ceiling (`0.5`), and `1e-20` denormal flushing with pure-JS base64 decoding (safe without `atob`/`Buffer`).
- **`packages/audio/src/chimes/voice.ts`**:
  - Backs `ChimeVoice` synchronously via `createChimeWasmInstance()` (preserving pure-TS fallback when disabled/unavailable) with pre-allocated `#q128L`/`#q128R` `128`-frame quantum views for zero-alloc `TypedArray.set` output copying.
- **`packages/audio/src/chimes/wasm.test.ts`**:
  - Verifies `<= 4,096 B` binary size, `0` imports, `bytes.ts` parity, `build.ts --check` `.wat` parity, fallback toggle parity across all `16` scale×material presets, `10,000`-frame `right === null` chunked synthesis, calm decay/mute silence, denormal bounds, and Rule-9 constant `10x` CI budget (`20.0 ms` cap for `2.0 ms` real 1-second 48 kHz budget).

## Verification & Measurements

- **Binary & Parity (`src/chimes/wasm.test.ts`):**
  - `chime-kernel.wasm`: **`1,347 bytes`** (`<= 4,096 B`), `0` host imports, `node src/chimes/wasm/build.ts --check` PASS.
  - **Parity `maxDiff` across all `16` scale × material presets, pan/mono, `10,000`-sample multi-chunk `right === null`, calm decay, and mute:** **`0.000e+0`** (bit-exact `<= 1e-6`).
  - **Throughput (`measureBudget`, `48 kHz`):**
    - `375 x 128`-frame AudioWorklet blocks (`1s`): **WASM `0.558 ms`** vs TS `4.354 ms` (**`7.80x` faster**) — Rule-9 `10x` ceiling `< 20.0 ms` (`2.0 ms` real budget).
    - Single `128`-frame quantum (`src/chimes/chimes.test.ts`): **`1.36 us`** (`150 us` budget).
- **Post-edit Checks:**
  - `pnpm exec biome check packages/audio/src/chimes/{voice.ts,wasm.test.ts,wasm/}`: PASS (`5` files, `0` issues).
  - `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
  - `pnpm turbo run typecheck lint --affected`: PASS (`12/12` — `@arcward/{audio,noise,render,sim,web,worldgen}`).
  - `pnpm --filter @arcward/audio exec vitest run --project node`: PASS (`27/27` files, `168/168` tests).
  - `pnpm --filter @arcward/web exec vitest run --project node`: PASS (`116/116` files, `530/530` tests).
  - `pnpm --filter @arcward/web build`: PASS (`919ms`).

## Merge Reconciliation with `origin/main` (`#2142` -> `#2144`)

- Merged `origin/main` (`400a64d1`, `#2142`) cleanly without rebasing (`[antigravity hydrogen-l-tf-high]`).
- Preserved `#2142`'s `softLimit`, `!left` guard, and denormal `#currentGain` flush on both the TS and WAT/WASM paths (`instanceof Float32Array` buffer guard + `flushDenormal` on `memF64[CHIME_WASM_STATE_F64_OFFSET]`).
- Re-verified after merge: `biome` (`138` audio files), `@arcward/audio typecheck`, `node tools/check/src/cli.ts` (`wasm-budget` `1,347 B <= 4,096 B` + `0` imports + `no-innerhtml`), and `@arcward/audio` Node Vitest **`28/28 (182/182)`** PASS (`ChimeVoice quantum(128): raw=1.37 us`, `5.88s`).
