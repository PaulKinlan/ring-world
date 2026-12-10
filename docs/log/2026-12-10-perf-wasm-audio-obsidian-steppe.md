# 2026-12-10 — Pure WAT/WASM AudioWorklet DSP Kernel for `packages/audio/src/obsidian-steppe/`

- **Author:** `[antigravity gemini-4-neon-high]` (`worldgen-terrain`)
- **Branch:** `antigravity/perf-wasm-audio-obsidian-steppe`
- **Scope:** `packages/audio/src/obsidian-steppe/wasm/{obsidian-steppe-kernel.wat,obsidian-steppe-kernel.wasm,build.ts,bytes.ts,index.ts}`, `packages/audio/src/obsidian-steppe/{engine.ts,public.ts,wasm.test.ts}`, and this log file. Zero edits outside `packages/audio/src/obsidian-steppe/` and `docs/log/`.

## What Was Built

1. **Hand-written zero-import WAT/WASM DSP kernel (`packages/audio/src/obsidian-steppe/wasm/obsidian-steppe-kernel.wat`):**
   - Compiled via `wat2wasm` (`packages/audio/src/obsidian-steppe/wasm/build.ts`) to **`3,402 B <= 4,096 B`** (`obsidian-steppe-kernel.wasm` + base64 `bytes.ts`, verified bit-exact by `build.ts --check`).
   - **`0` imports**, **`2` exports** (`mem`, `renderBlock`), static 1-page memory `(memory (export "mem") 1 1)` (`65,536 B`, `0` `memory.grow`), disjoint layout up to byte `33,791 < 65,536` (`<= 4,096`-frame chunk clamp).
   - Implements bit-exact `XorShift32` PRNG, 4 Zavalishin TPT SVF bandpass filters (`harpSvfL/R`, `humSvfL/R`), degree-17 Horner `sin(rad)` (`< 1e-13` error) for gust LFO & voice partials, 6-voice SoA transient pool (vitreous obsidian shard clinks `2.76x` + hexagonal basalt column resonance `1.5x`) with autonomous inter-arrival schedulers and round-robin voice stealing, `1e-20` denormal flushing (`flushDenormal`), and `0.75`-knee / `0.35`-slope `softClip`.
   - Keeps `sampleMonoAudio` (`stateI32[3]`) strictly decoupled from `monoFold` (`stateI32[2] = monoAudio || outR === outL`) so autonomous voices spawned while `outR === outL && !monoAudio` compute identical constant-power stereo pan gains to the pure-TS reference and never drift when stereo rendering resumes.
2. **AudioWorklet-safe runtime (`packages/audio/src/obsidian-steppe/wasm/index.ts`):**
   - Pure-JS `B64_LUT` decoder (`0` runtime `atob`/`Buffer`, safe in `AudioWorkletGlobalScope`, Web Workers, and Node).
   - Pre-bound typed memory views (`stateF64`, `stateI32`, 6-voice SoA views, `outL128/R128`, `outL4096/R4096`) and `copyOutputs` guarding `if (right !== left)`.
   - Automatic transparent pure-TS fallback when `WebAssembly` is missing, throws under CSP, or is toggled off via `setObsidianSteppeWasmEnabled(false)`.
3. **Engine & Public Surface (`engine.ts`, `public.ts`):**
   - Precomputes `#smooth`, `#lfoInc`, `#shardSweep`, `#shardDecay`, and `#columnDecay` and pre-warms `getObsidianSteppeWasmKernel()` in `ObsidianSteppeEngine` constructor (`0` hot-loop `Float32Array` allocations).
   - Preserves exact `0.0000` silence fast-paths for vacuum (`airDensity <= 0.005`), wrecked hulks, O'Neill Option B glass bays, and idle (`steppePresence <= 0.02`), and safely clamps `frames = outR === outL ? outL.length : Math.min(outL.length, outR.length)`.
   - Re-exports `isObsidianSteppeWasmActive`, `isObsidianSteppeWasmEnabled`, and `setObsidianSteppeWasmEnabled` from `public.ts` (already re-exported by `packages/audio/src/index.ts`).

## Verification & Measurements

### Binary, Parity & Allocation Checks (Node, `vitest --project node --repeats 10`)
- **WASM binary size:** `3,402 B` (`<= 4,096 B` budget, `0` imports, `1` static `65,536 B` page, `0` `memory.grow`, `build.ts --check` PASS).
- **Differential Float32 parity vs pure-TS reference (`wasm.test.ts`):**
  - **`maxAbsDiff = 0.000e+0`** (`< 1e-6` limit) across all 4 modes (`basalt-harp`, `obsidian-plain`, `sea-stack`, `mesa-rim` at `48 kHz` and `44.1 kHz`), 6-voice saturation & round-robin stealing, `76,800`-frame autonomous spawns (`shardCount > 0`, `columnCount > 0`), `monoAudio` bit-identity (`outL[i] === outR[i]`), `reducedMotion`, mid-stream `setSample` transitions, and `5,000`-frame multi-chunking.
  - Exact `shardCount`, `columnCount`, and `activeVoices` parity across all scenarios.
  - Aliased-buffer isolation (`outR === outL && !monoAudio` over `76,800` frames followed by stereo continuation): exact autonomous spawn parity and `< 1e-6` waveform parity.
  - Exact `0.0000` silence verified in WASM for vacuum, wrecked, Option B, and idle regimes.
  - Interleaved dual engines (`maxAbsDiff = 0`) and alternating per-block WASM <-> TS toggle (`< 1e-6`).
  - Hot-loop `Float32Array` allocation audit via `Proxy`: **`0` allocations** over `64` consecutive active 128-frame blocks.
- **AudioWorklet 128-frame CPU budget (`measureBudget` from `@arcward/perfkit`, 6-voice active stress @ `48 kHz`, Rule-9 `<= 0.05 ms` real / `< 0.50 ms` 10x CI cap):**
  - **WASM:** `0.0189 ms` raw (`0.0168 ms` norm) — **`2.6x` under** the `0.05 ms` real budget (`29.8x` under the `0.50 ms` 10x cap).
  - **Pure TS baseline:** `0.0409 ms` raw (`0.0409 ms` norm).
  - **Measured speedup:** **`2.24x–2.47x`** (`2.44x` representative single run; `10/10` repeats `0.0179–0.0194 ms` WASM vs `0.0428–0.0459 ms` TS).
  - Existing `obsidian-steppe.test.ts` default-stress 128-frame CPU check: **`0.0051 ms`** (`factor=1.00`, `8/8` tests PASS).

### Off-GPU Gate Status
- `node --experimental-strip-types packages/audio/src/obsidian-steppe/wasm/build.ts --check`: PASS (`3,402 B <= 4,096 B`)
- `pnpm --filter @arcward/audio exec biome check src/obsidian-steppe/`: PASS (`0` errors, `0` warnings)
- `pnpm --filter @arcward/audio typecheck`: PASS
- `pnpm --filter @arcward/audio exec vitest run --project node --repeats 10 src/obsidian-steppe/obsidian-steppe.test.ts src/obsidian-steppe/wasm.test.ts`: PASS (`2/2` files, `17/17` tests x10)
- `pnpm check --browser=none`: PASS (`15 s`, `7/7` Turbo tasks uncached, `17/17` repo checks, `@arcward/audio` lint + typecheck + node tests, `@arcward/web` lint + typecheck + build + `267/267` node files / `1,524/1,524` tests)
- Full `pnpm check` under `[gpu-lock]` (`pnpm install --frozen-lockfile --prefer-offline` first, latest `origin/main` merged in): **`pnpm check passed on 398f336b3 in 30 s`**. This includes `@arcward/audio:test:browser` (Chromium, uncached): `14/14` files, `32/32` tests, `6.5 s`.
