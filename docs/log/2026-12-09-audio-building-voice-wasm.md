# 2026-12-09 — `BuildingVoice` `<= 4,096 B` Zero-Import WAT/WASM DSP Kernel (`#736`)

Tool / Model: `[antigravity gemini-flash-next]`

## What I did

Implemented a hand-written, zero-import `1,768 B` WAT/WASM DSP synthesis kernel (`building-kernel.wasm <= 4,096 B`) for `BuildingVoice` (`packages/audio/src/building/voice.ts`), keeping all work strictly inside `packages/audio/src/building/{wasm/*,voice.ts,wasm.test.ts}` (`0` edits to `building.test.ts`, `start.ts`, `public.ts`, `packages/audio/src/index.ts`, `packages/core`, or `pnpm-lock.yaml`).

- **`packages/audio/src/building/wasm/building-kernel.wat`** (`-> building-kernel.wasm`, **`1,768 B`**):
  - Single-page (`64 KB`) zero-import linear-memory kernel exporting `mem` and `renderBlock(count: i32) -> i32`.
  - Executes the per-sample DSP loop in WASM (`f64` math + `Float32Array` output buffers up to `4,096` frames):
    1. Muffled exterior shelter wind (`XorShift32` + Zavalishin `TptSvf` lowpass) with asymmetric `0.96` stereo decorrelation.
    2. Crystalline shelter beacon hearth dual-harmonic tone (`110 Hz` + `165 Hz`).
    3. Up to 8 polyphonic placement/removal cue slots (`timber-beam`, `stone-wall`, `roof-slate`, `alloy-strut`, `shelter-beacon`) with `place`/`remove` pitch & decay curves, quadratic/linear sweep, `TptSvf` bandpass transient grit, `f32`-exact age stepping, stereo panning, mono/`right===null` collapse, `[-0.98, 0.98]` clipping, and end-of-block denormal flushing (`1e-20`).
- **`packages/audio/src/building/wasm/build.ts` & `bytes.ts`**:
  - `wat2wasm` compile + `--check` verifier enforcing `WebAssembly.validate` and `<= 4,096 B` synchronous limit.
- **`packages/audio/src/building/wasm/index.ts`**:
  - Lazy singleton runtime using pure-JS `atob`-free base64 decoding (`decodeBuildingWasmBase64`, `AudioWorkletGlobalScope`/`workerd` safe), `setForceBuildingTsFallback`, `isBuildingWasmActive`, and `resetBuildingWasmCacheForTest`.
- **`packages/audio/src/building/voice.ts`**:
  - Routes active renders to `getBuildingWasmRuntime()` (zero-allocation `128`-frame fast path via pre-sliced `outL128`/`outR128` views + chunked `<= 4,096` fallback), skipping slot memory sync whenever `anySlot === false` while keeping RNG, phases, SVF filters, and cue slots synchronized for seamless TS fallback or live `activeTriggers` inspection.
- **`packages/audio/src/building/wasm.test.ts`**:
  - Verifies `1,768 B <= 4,096 B`, zero imports, bit-exact `.wasm`/base64 match, `atob`-free decode, missing `WebAssembly` fallback, `<= 1e-6` float32 parity across `500` blocks (all 5 part kinds, `place`/`remove`, slot stealing, shelter wind/hearth, mono & `right === null`, vacuum drain), odd/`5,000`-frame chunk (`480 Hz`), interleaved dual voices, mid-stream TS fallback toggle, and Rule-9 `measureBudget` (`10x` ceiling around `0.25 ms` real budget).

## Measurements

- **Binary Size:** `1,768 bytes` (`<= 4,096 bytes`, `0` imports).
- **ABBA Benchmark (`40,000` x `128`-frame blocks at `48 kHz`, Node v25.3.0):**
  - Continuous beds (shelter-muffled wind + beacon hearth):
    TS `5.274 µs/block` -> WASM **`1.140 µs/block`** (**`4.62x` speedup**, `-4.134 µs/block`).
  - Polyphonic placement/removal cues + beds (`2` triggers every `32` blocks + wind/hearth):
    TS `70.927 µs/block` -> WASM **`24.090 µs/block`** (**`2.94x` speedup**, `-46.837 µs/block`).
- **Rule-9 `measureBudget` (`building/wasm.test.ts`):** `0.0013 ms/block` (`1.3 µs`, factor `1.00`, `192x` below `0.25 ms` budget).

## Verification

- `node packages/audio/src/building/wasm/build.ts --check`
- `pnpm exec biome check packages/audio/src/building/wasm/ packages/audio/src/building/voice.ts packages/audio/src/building/wasm.test.ts docs/log/2026-12-09-audio-building-voice-wasm.md`
- `pnpm --filter @arcward/audio test`
- `node tools/check/src/cli.ts`
- `pnpm turbo run typecheck lint --affected`
- `pnpm --filter @arcward/web build`
