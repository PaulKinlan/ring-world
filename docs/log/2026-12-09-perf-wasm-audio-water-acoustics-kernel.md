# Session log: WASM audio kernel for `water-acoustics` (#736 / #2219 / #8982 Step 3)

- **Tool / Model:** Antigravity (`worldgen-terrain`, `[antigravity gemini-flash-next]`)
- **Branch:** `antigravity/perf-wasm-audio-water-acoustics-kernel`
- **Issue / Refs:** `Refs #736, #2219` (Swarm `#8982` Step 3)

## What was done

1. Added zero-import, static 1-page WebAssembly DSP kernel `packages/audio/src/water-acoustics/wasm/water-acoustics-kernel.wat` (`(memory (export "mem") 1 1)`, zero `memory.grow`, exports `mem` and `renderBlock(frames, flushEnd)`):
   - Implements the full `WaterAcousticsEngine` per-sample synthesis loop in linear memory: 45 ms exponential envelope ramps, short-circuiting xorshift32 PRNG, 2-pole hydrophone low-pass filters + swell LFO, Minnaert rising bubble pop spawner/oscillators (`MAX_BUBBLES = 3`), harmonic whale sub-call spawner/oscillator, shoreline wave-lap low-pass filters + stereo surge LFOs, waterfall cascade SVF bandpass + body low-pass filters, exact `monoAudio` fold-down, C1 soft-knee limiter with non-finite clamp, quiet-envelope clamp, and end-of-block denormal flush (`< 1e-24 -> 0`).
   - Uses bounded Cody-Waite `fdlibm` trig (`$dtrig` / `$mediumRem` / `$kernelSin` / `$kernelCos`) matching V8 `Math.sin` / `Math.cos` down to IEEE-754 rounding.
   - Clamps out-of-range `$frames` (`<= 0` early return, `> 4096` clamp to `4096`).
2. Added reproducible build script `packages/audio/src/water-acoustics/wasm/build.ts` (`--check` verified against `wat2wasm`), committed compiled `water-acoustics-kernel.wasm` (**3,759 B** <= 4,096 B), and generated `bytes.ts`.
3. Added zero-allocation `AudioWorkletGlobalScope`-safe runtime `packages/audio/src/water-acoustics/wasm/index.ts` using pure-JS `Int16Array(128)` `B64_LUT` (no `atob`, no `Buffer`), lazy synchronous `WebAssembly.Module` + 1-page `WebAssembly.Instance`, `getWaterAcousticsWasmBytes()`, `getWaterAcousticsWasmModule()`, `getWaterAcousticsWasmKernel()`, `isWaterAcousticsWasmActive()`, `setForceWaterAcousticsTsFallback()`, and `resetWaterAcousticsWasmForTests()`.
4. Hooked `WaterAcousticsEngine.processBlock` in `packages/audio/src/water-acoustics/engine.ts` (`#processBlockWasm`), keeping the exact `0.0000` silent fast-path and transparent pure-TS fallback (`getWaterAcousticsWasmKernel() === null`).
5. Added `packages/audio/src/water-acoustics/wasm.test.ts` testing binary budget/imports/static 1-page memory/`atob`+`Buffer`-free decoding/`--check` parity, frame-count bounds clamping, `WebAssembly === undefined` and throwing-`Module` TS fallback, bit-identical Float32 parity across submerged (including spawned bubbles & full whale call + mute decay), cascade + wave-lap + soft-knee saturation, `monoAudio`, `reducedMotion`, `> 4,096`-frame chunking, silence, interleaved dual engines, mid-stream TS toggle, and Rule-9 `@arcward/perfkit` `measureBudget`.

## Measurements (verified after final edit)

- `water-acoustics-kernel.wasm`: **3,759 B** (`<= 4,096 B` cap, `0` WASM imports, static 1 page = `65,536 B`).
- `node packages/audio/src/water-acoustics/wasm/build.ts --check`: PASS (`OK: water-acoustics-kernel.wasm (3759 B <= 4096 B) and bytes.ts match water-acoustics-kernel.wat`).
- `pnpm exec biome check packages/audio/src/water-acoustics/engine.ts packages/audio/src/water-acoustics/wasm/build.ts packages/audio/src/water-acoustics/wasm/bytes.ts packages/audio/src/water-acoustics/wasm/index.ts packages/audio/src/water-acoustics/wasm.test.ts`: PASS (`Checked 5 files in 6ms`).
- `pnpm --filter @arcward/audio run typecheck` (`tsc --noEmit -p tsconfig.json`): PASS (`0` errors).
- `pnpm --filter @arcward/tool-check test`: **10/10 files passed, 68/68 tests passed**.
- Differential parity (`packages/audio/src/water-acoustics/wasm.test.ts`, `@arcward/perfkit` `measureBudget`, 128-frame quantum x 40 blocks, 5 rounds + 1 warmup):
  - `maxAbsDiff = 0.000e+0` (limit `1.000e-6`) across submerged (1,500 blocks with active bubbles & whale call + decay), cascade + shoreline + saturation, `monoAudio`, `reducedMotion`, `5,000`-frame chunking, and `0.0000` silence.
  - WASM `processBlock`: `0.0033 ms` raw (`0.0033 ms` normalised, `factor=1.00`) vs TS baseline `0.0046 ms` raw (`0.0046 ms` normalised), `1.42x` speedup (`< 0.25 ms` real AudioWorklet budget, `< 2.5 ms` Rule-9 10x CI guard).
- `pnpm --filter @arcward/audio exec vitest run --project node src/water-acoustics/`: **2/2 files passed, 13/13 tests passed** (`water-acoustics.test.ts` budget log: `0.0027 ms` raw / normalised).
- `pnpm --filter @arcward/audio exec vitest run --project node`: **58/58 files passed, 349/349 tests passed**.
- `pnpm --filter @arcward/web run build`: PASS (`✓ built in 990ms`).
- `#8544` IP word-boundary check across `packages/audio/src/water-acoustics/`: PASS (`IP_CHECK_CLEAN`).
