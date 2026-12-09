# Session log — Hand-written <= 4,096 B WAT/WASM DSP kernel for `@arcward/audio` `WeatherVoice`

- **Tool / model:** `[antigravity gemini-flash-next]`
- **Date:** 2026-12-09
- **Branch:** `antigravity/perf-audio-weather-voice-wasm`
- **Refs:** `#736` (real-time AudioWorklet CPU optimization)

## Scope (`7` owned files; zero edits to `packages/audio/src/weather/{weather.test.ts,start.ts,public.ts}`, `packages/audio/src/index.ts`, `packages/core`, or `pnpm-lock.yaml`)

- **`packages/audio/src/weather/wasm/weather-kernel.wat`** -> **`weather-kernel.wasm`** (**`3,023 B <= 4,096 B`**, zero imports):
  - Hand-written synchronous WASM DSP module containing `$renderBlock(count, flushEnd)` plus exact `$svfStep` (TPT Zavalishin bandpass/lowpass), `$xorshiftU32` PRNGs (`#rng`, `#rainNoiseL`, `#rainNoiseR`, `#thunderRng`), symmetric degree-13 `$sinApprox` (`< 7e-10` error), range-reduced `$expNeg` (`< 2e-10` error), 6-slot stochastic rain-droplet grain pool (`$spawnDrop` / `$scheduleNextDrop`), 2-slot overlapping rolling thunderclap synthesizer, mono/stereo pan mixdown, `$softLimit`, and end-of-block denormal flush (`1e-20`).
- **`packages/audio/src/weather/wasm/build.ts`** & **`packages/audio/src/weather/wasm/bytes.ts`**:
  - Compiles `.wat -> .wasm` via `wat2wasm`, validates `<= 4,096 B` synchronous module cap, emits `WEATHER_KERNEL_WASM_B64`, and supports `--check` reproducibility verification.
- **`packages/audio/src/weather/wasm/runtime.ts`**:
  - Synchronous `new WebAssembly.Module` compilation with pure-JS ASCII base64 decoder (`decodeWeatherBase64`, zero reliance on `atob` or `Buffer` for `AudioWorkletGlobalScope`), isolated per-voice WASM linear memory + zero-allocation typed-array views (`createWeatherKernelViews`), and transparent pure-TypeScript `1 KiB` fallback (`setWeatherWasmDisabled`, `isWeatherWasmActive`) when `WebAssembly` is absent or restricted.
- **`packages/audio/src/weather/voice.ts`**:
  - Unified backing buffer layout across WASM & TS fallback paths, zero per-block heap allocations (`AudioWorklet.process`-safe), chunking `count > 512` cleanly via `WEATHER_KERNEL_MAX_BLOCK`, keeping speed-of-sound delay queue & block parameter smoothing cleanly synchronized.
- **`packages/audio/src/weather/wasm.test.ts`**:
  - Tests `<= 4,096 B` binary & `atob`/`Buffer`-free decoding, `<= 1e-6` float32 sample parity across clear/idle, light/heavy rain + droplets, sheltered/submerged muffling, stereo + mono + `right === null`, multi-chunk `> 512` frames, rain decay denormal flush, vacuum cut, missing `WebAssembly` fallback, and Rule-9 constant `10x` ceiling (`< 1.5 ms` vs real `0.15 ms` budget via `@arcward/perfkit` `measureBudget`, zero raw `performance.now()`).

## Benchmarks & Verification (`apple · M-series`, Node v25.3.0)

- **Paired A/B `WeatherVoice.render()` microbenchmark (`50,000 x 128`-frame stereo quanta, `48 kHz`):**
  - Rain + droplet grains (`rainIntensity: 0.9, shelter: 0.1`): TS `6.154 µs/block` -> WASM **`1.678 µs/block`** (**`3.67x` faster**).
  - Rain + droplets + overlapping rolling thunder (`rainIntensity: 0.9, shelter: 0.1` + periodic strikes): TS `16.506 µs/block` -> WASM **`4.822 µs/block`** (**`3.42x` faster**).
- **`measureBudget` in Vitest (`@arcward/perfkit`, 200 quanta):**
  - `weather.test.ts`: `0.0416 ms/block` pre-WASM -> **`0.0046 ms/block`** (`9.0x`).
  - `wasm.test.ts`: **`0.0029 ms/block`** normalised (`0.0054 ms` raw, well under `1.5 ms` Rule-9 10x CI cap).
- **Float32 output parity (`20,000+` samples):** Max sample delta vs TS fallback `< 1e-8` (`<< 1e-6`, `totalDropsTriggered`, `activeDrops`, `activeThunderVoices`, `totalThunderArrived`, and `frames` identical).
- **Post-final-edit checks:**
  - `node --experimental-strip-types packages/audio/src/weather/wasm/build.ts --check`: PASS (`3,023 B <= 4,096 B`).
  - `pnpm exec biome check packages/audio/src/weather/`: PASS (`0` errors, `0` warnings).
  - `pnpm --filter @arcward/audio exec tsc --noEmit`: PASS.
  - `pnpm --filter @arcward/audio exec vitest run --project node`: **`27/27` (`169/169`) PASS** (incl. untouched `weather.test.ts` `7/7` and `wasm.test.ts` `4/4`).
  - `node tools/check/src/cli.ts`: PASS.
  - `pnpm turbo run typecheck lint --affected`: **`12/12` PASS**.
  - `pnpm --filter @arcward/web build`: PASS (`846 ms`).
