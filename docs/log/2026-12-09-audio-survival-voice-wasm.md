# 2026-12-09 — `SurvivalVoice` `<= 4,096 B` Zero-Import WAT/WASM DSP Kernel (`#736`)

Tool / Model: `[antigravity gemini-flash-next]`

## What I did

Implemented a hand-written, zero-import `2,306 B` WAT/WASM DSP synthesis kernel (`survival-kernel.wasm` <= `4,096 B`) for `SurvivalVoice` (`packages/audio/src/survival/voice.ts`), keeping all work strictly inside `packages/audio/src/survival/{wasm/*,voice.ts,wasm.test.ts}` (`0` edits to `survival.test.ts`, `start.ts`, `public.ts`, `packages/audio/src/index.ts`, `packages/core`, or `pnpm-lock.yaml`).

- **`packages/audio/src/survival/wasm/survival-kernel.wat`** (`-> survival-kernel.wasm`, **`2,306 B`**):
  - Single-page (`64 KB`) zero-import linear-memory kernel exporting `mem` and `renderBlock(count: i32) -> i32`.
  - Runs the per-sample DSP inner loop cleanly in WASM (`f64` math + `Float32Array` output chunks up to `4,096` frames):
    1. Suit/visor respiration (`XorShift32` PRNG + Zavalishin `TptSvf` bandpass + inhale/exhale sine envelope).
    2. Physiological lub-dub cardiac S1/S2 pulses (`$exp` + `$sin` in `f64`).
    3. Enclosed shelter hearth harmonic drone + `TptSvf` lowpass ember noise.
    4. Up to 8 polyphonic cue slots (`visor-seal`, `pressurize`, `depressurize`, `shelter-warmth`, `stamina-recover`, `hypothermia-chime`) with hard vacuum external-cue gating, exponential envelope decay, `f32`-matched age quantization, `TptSvf` noise hiss, mono/stereo panning, and end-of-block denormal flushing (`1e-20`).
- **`packages/audio/src/survival/wasm/build.ts` & `bytes.ts`**:
  - `wat2wasm` build + `--check` verification script enforcing `WebAssembly.validate` and `<= 4,096 B` synchronous compilation limit.
- **`packages/audio/src/survival/wasm/index.ts`**:
  - Lazy singleton runtime via pure-JS `atob`-free base64 decoder (`decodeSurvivalWasmBase64`, `AudioWorkletGlobalScope` safe), graceful TS fallback when `WebAssembly` is unavailable or `setForceSurvivalTsFallback(true)` is active, and `resetSurvivalWasmCacheForTest()`.
- **`packages/audio/src/survival/voice.ts`**:
  - Routes `SurvivalVoice.render()` through `getSurvivalWasmRuntime()` (zero per-block allocation on both `128`-frame `AudioWorklet` fast path via pre-sliced `outL128`/`outR128` views and arbitrary `chunk <= 4,096` paths) while syncing RNG, continuous phases, SVF states, and active cue slots bidirectionally for seamless mid-stream fallback/inspection.
- **`packages/audio/src/survival/wasm.test.ts`**:
  - Verifies `2,306 B <= 4,096 B`, zero imports, bit-exact `.wasm`/base64 match, `atob`-free decode, missing `WebAssembly` fallback, `<= 1e-6` float32 parity across `1,000` blocks (all 6 cue kinds, slot stealing, breath, heart, shelter, mono collapse, vacuum silence), odd/multi-chunk (`1`, `17`, `513`, `5000`) renders at `480 Hz` & `48 kHz`, interleaved dual-voice isolation + mid-stream fallback toggling, and Rule-9 `measureBudget` (`10x` ceiling around `0.25 ms` real budget).

## Measurements

- **Binary Size:** `2,306 bytes` (`<= 4,096 bytes`, `0` imports).
- **ABBA Benchmark (`40,000` x `128`-frame blocks at `48 kHz`, Node v25.3.0):**
  - Continuous physiological beds (pressurized visor breath + cold/hypoxia lub-dub heartbeat + shelter hearth):
    TS `8.565 µs/block` -> WASM **`1.963 µs/block`** (**`4.36x` speedup**, `-6.602 µs/block`).
  - Polyphonic cues + continuous (`2` cues triggered every `64` blocks + continuous beds):
    TS `53.831 µs/block` -> WASM **`18.876 µs/block`** (**`2.85x` speedup**, `-34.955 µs/block`).
- **Rule-9 `measureBudget` (`survival/wasm.test.ts`):** `0.0020 ms/block` (`2.0 µs`, factor `1.00`, `125x` below `0.25 ms` budget).

## Verification

- `node packages/audio/src/survival/wasm/build.ts --check`
- `pnpm exec biome check packages/audio/src/survival/wasm/ packages/audio/src/survival/voice.ts packages/audio/src/survival/wasm.test.ts docs/log/2026-12-09-audio-survival-voice-wasm.md`
- `pnpm --filter @arcward/audio test`
- `node tools/check/src/cli.ts`
- `pnpm turbo run typecheck lint --affected`
- `pnpm --filter @arcward/web build`
