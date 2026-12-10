# 2026-12-10 — Hand-Written Zero-Import WAT/WASM AudioWorklet DSP Kernel for `packages/audio/src/redwood-canopy/`

- **Tool / Model:** `[antigravity gemini-4-neon-high]` (`render-sky`)
- **Branch:** `antigravity/perf-wasm-audio-redwood-canopy`

## Summary of Changes

1. **Hand-written zero-import WAT/WASM AudioWorklet DSP kernel (`packages/audio/src/redwood-canopy/wasm/`):**
   - `redwood-canopy-kernel.wat` -> `redwood-canopy-kernel.wasm` (**`2,881 B <= 4,096 B`** synchronous main-thread / `AudioWorkletGlobalScope` compilation cap, `0` WASM imports, static 1-page `65,536 B` linear memory, `0` `memory.grow`, exports `mem` and `renderBlock`).
   - Synthesizes the complete per-sample `RedwoodCanopyEngine` pipeline inside WASM: deterministic `XorShift32` noise & inter-arrival timers (`samplesUntilDrip`, `samplesUntilCall`, `#allocVoice`, auto-triggered needle drips and canopy calls with constant-power pan), smoothed bed envelopes & master gain, sway LFO (`reducedMotion` freeze), 4× Zavalishin `TptSvf.stepBand` cathedral needle wind and resonant timber trunk filters, 6-voice `f32`-matched SoA transient pool (matching TS `Float32Array` rounding bit-for-bit), `flushDenormal` (`1e-20`), `softClip`, bit-identical `monoAudio` fold-down, peak tracking, and `<= 4,096`-frame chunk bounds (`outR` ends at byte `33,791 < 65,536`).
   - `build.ts` compiles `.wat -> .wasm` via `wat2wasm`, validates `<= 4,096 B`, `0` imports, and `65,536 B` static 1-page memory, and generates `bytes.ts`.
   - `index.ts` provides a pure-JS `AudioWorkletGlobalScope`-safe base64 LUT decoder (`decodeRedwoodCanopyWasmBase64`, `0` runtime `atob`/`Buffer`), lazy synchronous compilation with transparent pure-TS fallback when `WebAssembly` is missing/throws/disabled, and zero-allocation output copying (`copyOutputs`).

2. **Transparent wiring & public controls (`engine.ts`, `public.ts`):**
   - Wired `RedwoodCanopyEngine.process(outL, outR)` to preserve the exact `0.0000` silence fast-path (vacuum, wrecked, O'Neill Option B glass bay, low canopy, gain 0) and execute active blocks through `RedwoodCanopyWasmKernel` in `<= 4,096`-frame chunks with full state sync (isolating interleaved engines and mid-stream WASM <-> TS toggles), falling back cleanly to pure-TS whenever WASM is disabled or unavailable.
   - Exported `isRedwoodCanopyWasmAvailable`, `setRedwoodCanopyWasmEnabled`, and `isRedwoodCanopyWasmEnabled` from `packages/audio/src/redwood-canopy/public.ts` (automatically re-exported by `packages/audio/src/index.ts`, which was not modified).

3. **Parity, invariant & budget tests (`packages/audio/src/redwood-canopy/wasm.test.ts`):**
   - Verified binary size (`2,881 B <= 4,096 B`), `0` imports, static 1-page memory, `0` `memory.grow`, `0` runtime `atob`/`Buffer`, and bit-exact `build.ts --check` vs `wat2wasm`.
   - Verified Float32 differential parity **`maxAbsDiff = 1.490e-8`** (`< 1e-6`) across all 4 modes (`redwood-grove`, `cloud-canopy`, `mist-ravine`, `timber-ridge`), 260 blocks with auto-scheduled drips & calls, `monoAudio` bit-identity, `reducedMotion`, 5,000-frame multi-chunk rendering, shared `outR === outL` buffers, interleaved dual engines, mid-stream WASM <-> TS toggles, exact `0.0000` silence fast-path, and missing/throwing `WebAssembly` fallback.

## Measurements (Node.js v25.3.0, Apple Silicon, 128-frame stereo block @ 48 kHz, median of 9 rounds × 2,000 blocks after 3 warmups)

| Workload | Pure-TS (`ms/block`) | WAT/WASM (`ms/block`) | Speedup |
| --- | --- | --- | --- |
| Steady canopy bed + auto-scheduled drips/calls | `0.01129 ms` | `0.00415 ms` | **`2.72x`** |
| Peak 6-voice active burst (3 drips + 3 calls) | `0.01607 ms` | `0.00645 ms` | **`2.49x`** |

- Rule-9 `measureBudget` (`redwood-canopy.test.ts` 128-sample block): `raw = 0.0051 ms`, `norm = 0.0045 ms` (`<= 0.05 ms` real, `<= 0.50 ms` 10x CI cap).
- Rule-9 `measureBudget` (`wasm.test.ts` 128-frame stereo block): `raw = 0.0043 ms`, `norm = 0.0033 ms` (`<= 0.05 ms` real, `<= 0.50 ms` 10x CI cap).

## Verification

### Off-GPU checks (passed)
- `node --experimental-strip-types packages/audio/src/redwood-canopy/wasm/build.ts --check` — `OK: redwood-canopy-kernel.wasm (2881 B <= 4096 B) and bytes.ts match redwood-canopy-kernel.wat`
- `pnpm exec biome check --vcs-enabled=false packages/audio/src/redwood-canopy/` — clean (`10` files, `0` warnings)
- `pnpm --filter @arcward/audio exec tsc --noEmit -p tsconfig.json` — clean (`0` errors)
- `pnpm --filter @arcward/audio exec vitest run --project node --repeats 10 src/redwood-canopy/redwood-canopy.test.ts src/redwood-canopy/wasm.test.ts` — `2/2` files, `12/12` tests × 10 passed
- `pnpm check --browser=none --no-shared-browser` — passed (`17/17` repo checks including `wasm-budget`, `test-hygiene`, `exports`)

### Full `[gpu-lock]` verification (passed)
- Merged latest `origin/main` (`dc09643e8`), `0` edits in `packages/audio/src/redwood-canopy/` beyond Part-1 PASS `2ec8ca5d0`.
- `node --experimental-strip-types packages/audio/src/redwood-canopy/wasm/build.ts --check` — `OK: redwood-canopy-kernel.wasm (2881 B <= 4096 B) and bytes.ts match redwood-canopy-kernel.wat`.
- `pnpm install --frozen-lockfile --prefer-offline && pnpm check` (uncached on merge commit `625b51191`, identical code to final pushed commit): **`pnpm check passed on 625b51191 in 24 s`** (`17/17` repo checks `3.0 s`, affected lint/typecheck/node/build across `@arcward/audio` & `@arcward/web`, plus uncached `@arcward/audio:test:browser` **`14 passed (14)` files / `32 passed (32)` tests in `5.58 s`**).
