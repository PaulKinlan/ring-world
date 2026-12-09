# 2026-12-09 — `SoundscapeVoice` Zero-Import WAT/WASM DSP Kernel

Tool / Model: `[antigravity gemini-flash-next]`

## What I did

Added a hand-written, zero-import synchronous WebAssembly DSP synthesis kernel (`4,043 B <= 4,096 B`) for default-on `SoundscapeVoice` (`packages/audio/src/soundscape/voice.ts`), keeping all existing external interfaces (`CaveReverb`, `public.ts`, `index.ts`, `SoundscapeParams`) intact and providing a transparent zero-allocation TypeScript fallback when `WebAssembly` is absent or forced off.

- **`packages/audio/src/soundscape/voice-wasm/soundscape-voice-kernel.wat` & `soundscape-voice-kernel.wasm` & `bytes.ts` & `build.ts`**:
  - Implements zero-import `WebAssembly.Module` (`4,043 B <= 4,096 B`) exporting `mem` (1 x 64 KiB page) and `renderBlock(count)` across 1,024-frame chunks (`SOUNDSCAPE_VOICE_WASM_MAX_CHUNK = 1024`).
  - Vectorizes per-sample smoothing across all 13 soundscape gains, daylight lowpass (`dayAlpha` / `dayGain`), all 13 `TptSvf` stages (rim shear A/B/width, high-altitude hiss L/R, foliage rustle L/R, waterfall low/high L/R, craft slipstream L/R/sub), xorshift32 RNG stepping (`$nextRng`, `$nextUnit`), 4-slot biome chorus FM grains, and 4-slot cave water-drip grains (`$spawnChorus`, `$spawnDrip`, `$schedInterval`).
  - Writes non-reverb blocks straight through accurate `$flush($tanh(...))` into `inOutL`/`inOutR`, or exports per-sample `dryL`/`dryR`/`caveWOut` into contiguous linear memory views when `CaveReverb` (`reverbActive`) is enabled.
- **`packages/audio/src/soundscape/voice-wasm/index.ts`**:
  - Lazy synchronous `new WebAssembly.Module` + `WebAssembly.Instance` loader with pure-JS base64 decoder LUT fallback when `atob` is missing (`AudioWorkletGlobalScope`-safe), fixed preallocated typed-array views (zero per-block heap allocations), plus `setForceSoundscapeVoiceTsFallback`, `resetSoundscapeVoiceWasmCacheForTest`, and `isSoundscapeVoiceWasmActive`.
- **`packages/audio/src/soundscape/voice.ts`**:
  - Added `#renderWasm(...)` and unified `#finishBlock(...)` tail gain snapping across WASM and TS paths. Kept `reverb.ts`, `cues.ts`, `public.ts`, and `packages/audio/src/index.ts` completely untouched.
- **`packages/audio/src/soundscape/voice-wasm/wasm.test.ts`**:
  - Verifies `<= 4,096 B` zero-import binary & base64 sync, `<= 1e-6` float32 sample & grain-state parity across open-air sweeps, cave FDN reverb + active drips + biome chorus, `mono: true` / `right === null`, `480 Hz` / `2560`-sample multi-chunking, denormal fadeout, missing-`atob` AudioWorklet decode, missing-`WebAssembly` TS fallback, and Rule-9 constant `< 2.5 ms` CI timing guard via `@arcward/perfkit` `measureBudget`.

## Benchmarks (Apple M-series / Node v25.3.0, 48 kHz, 128-frame stereo quantum, 40,000 blocks after 4,000 warmup blocks)

Stand-alone A/B via `SoundscapeVoice.render(...)` toggling `setForceSoundscapeVoiceTsFallback(true/false)` (before `AmbienceVoice` WASM lands separately):

| Scenario | TS (`µs/block`) | WASM (`µs/block`) | Speedup |
| --- | ---: | ---: | ---: |
| Bare default (`/`, idle soundscape) | `8.942` | `7.390` | **`1.21x`** (`~1.7 µs` Soundscape overhead excl. `AmbienceVoice`) |
| Open-air all layers (rim + hiss + foliage + chorus + waterfall + craft) | `36.861` | `16.237` | **`2.27x`** (`-20.6 µs/block`) |
| Enclosed cave + drips + FDN reverb | `22.997` | `16.143` | **`1.42x`** (`-6.9 µs/block`) |

Note: `AmbienceVoice` (`~5.7 µs` TS -> `~1.9 µs` WASM in separate PR) runs first inside `SoundscapeVoice.render`; isolating `SoundscapeVoice`'s own open-air all-layers DSP loop drops it from `~31.2 µs` TS to `~10.5 µs` WASM (**`~2.97x`**).

## Verification

- `node packages/audio/src/soundscape/voice-wasm/build.ts --check` (`4,043 B <= 4,096 B`)
- `pnpm exec biome check packages/audio/src/soundscape/voice.ts packages/audio/src/soundscape/voice-wasm/`
- `node tools/check/src/cli.ts`
- `pnpm --filter @arcward/audio test`
- `pnpm turbo run typecheck lint --affected`
- `pnpm --filter @arcward/web build`
