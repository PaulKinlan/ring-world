# Audio `JS_WINS_REVERT` Cleanup & Linear-Memory Bounding (`Refs #5376`)

- **Agent:** `[antigravity gemini-flash-next]`
- **Date:** 2026-12-13
- **Branch:** `antigravity/perf-5376-audio-js-wins-revert-and-bound-memories` (fast-forwarded cleanly to `origin/main` @ `03020aaa9`)
- **Spec / Audit Reference:** Design 70 (`#5639` / `docs/log/2026-12-13-gh-5639.md`)

## Summary of Changes

1. **Reverted 3 `JS_WINS_REVERT` / tree-shaken WASM kernels to clean pure TS (`-7,527 B` raw `.wasm`):**
   - `packages/audio/src/rim-ascender/`: removed `wasm/` (`2,724 B` kernel, `.wat`, `bytes.ts`, `build.ts`, `index.ts`) and `wasm.test.ts`; dropped unused `isRimAscenderWasmActive` re-export from `public.ts` (`0` workspace consumers); removed WASM path from `synth.ts` (`495` LOC) and test cache reset from `rim-ascender.test.ts`.
   - `packages/audio/src/worklet/`: removed `wasm/` (`744 B` kernel, `.wat`, `bytes.ts`, `build.ts`, `index.ts`) and `wind-voice.wasm.test.ts`; kept pure-TS Zavalishin TPT SVF + `flushDenormal` in `wind-voice.ts` (`119` LOC).
   - `packages/audio/src/soundscape/`: removed `voice-wasm/` (`4,059 B` kernel, `.wat`, `bytes.ts`, `build.ts`, `index.ts`, `wasm.test.ts`) and `#renderWasm` plumbing from `voice.ts` (`1,314 -> 862` LOC), while preserving `AmbienceVoice` WASM (`3.95x`) and `CaveReverb` WASM (`14.35x`) inside `SoundscapeVoice`.
2. **Bounded all `18` remaining unbounded `.wat` linear memories (`(memory (export "mem") 1 1)`, `0 / 38` unbounded):**
   - Updated `.wat` and regenerated deterministic `.wasm` + `bytes.ts` (`build.ts` + `build.ts --check`, `+1 B` each = `+18 B` total: `49,525 B -> 49,543 B`, max `alpine-glacier-kernel.wasm` `3,895 B <= 4,096 B`) in:
     `alpine-glacier`, `ambience`, `beacon-chimes`, `biome-ambience`, `building`, `craft`, `cylinder-resonance`, `desert-canyon`, `echo-stones`, `fauna`, `footsteps`, `music`, `storm-audio`, `survival`, `transit`, `traversal-audio`, `volcanic-geothermal`, and `weather`.
   - Left `packages/audio/src/stings/**` untouched (already bounded `1/1`, disjoint ownership with `PR #5660`); `system-space` remains `1/4` (already bounded).
3. **Benchmarks & regression gates:**
   - Updated `packages/audio/src/biome-voices.bench.ts` (`41 -> 38` kernels, `ALL_38_VOICES`, `25` remaining + `13` in `dsp-core.bench.ts`, asserting `expect(unboundedCount).toBe(0)`), and removed `setForceSoundscapeVoiceTsFallback` from `packages/audio/src/dsp-core.bench.ts`.
   - Updated `packages/audio/src/desert-canyon/wasm.test.ts` to assert `(memory (export "mem") 1 1)` and `mem.grow(1)` throwing.
   - Updated `packages/audio/src/wasm-artifacts.test.ts` (`>= 38` kernels) and added `hasBoundedMemories` binary Memory-section validation (`flags & 1 === 1`) across every committed `.wasm` in `packages/audio/src/**`.

## Measurements

### Deleted Reverted `.wasm` Sizes

| Kernel | `.wasm` Bytes Removed |
| --- | ---: |
| `rim-ascender/wasm/rim-ascender-kernel.wasm` | `2,724 B` |
| `worklet/wasm/wind-kernel.wasm` | `744 B` |
| `soundscape/voice-wasm/soundscape-voice-kernel.wasm` | `4,059 B` |
| **Total removed** | **`7,527 B`** (`+18 B` bounded headers -> **`-7,509 B` net**) |

### Before vs. After Benchmark & Memory Residency (`pnpm --filter @arcward/audio bench`)

| Metric | Baseline (`origin/main` `58674ad73`, `41` voices) | After `#5376` (`38` voices) | Delta |
| --- | ---: | ---: | ---: |
| Discovered `.wasm` kernels | `41` | `38` | `-3` |
| Unbounded linear memories | `19` | **`0`** | **`-19`** |
| Linear memory pages (init total) | `43` (`2.69 MiB`) | **`39` (`2.44 MiB`)** | **`-4` (`-256 KiB`)** |
| Aggregate 128f WASM sum (`biome-voices`) | `446.1 us` (`16.7%` quantum) | **`340.7 us` (`12.8%` quantum)** | **`-105.4 us` (`-23.6%`)** |
| Aggregate 128f Pure-TS sum | `3,239.1 us` (`121.5%`) | `3,566.6 us` (`133.7%`) | — |
| Cold compile+instantiation sum | `1.73 ms` | `2.11 ms` | — |
| `core-dsp [128f]` `soundscape` composite | TS `0.8276 ms` vs WASM `0.8429 ms` | TS **`0.1085 ms`** (`108.54 us`) vs WASM **`0.0642 ms`** (`64.24 us`, **`1.69x`** fastest) | Hybrid WASM now faster (`Ambience` `3.95x` + `CaveReverb` `14.35x`) |
| `core-dsp [4096f]` `soundscape` composite | TS `5.0187 ms` vs WASM `8.0124 ms` | TS **`3.0080 ms`** vs WASM **`2.1149 ms`** (fastest) | Hybrid WASM now faster (`1.42x`) |

*(Note: in the post-edit `biome-voices` run, `stings` jittered to `1.26x` (`5.54 us` WASM vs `6.95 us` TS -> `JS_WINS_REVERT`) while remaining untouched per `PR #5660` file boundaries; all `38` kernels pass `maxPages` bounded validation and `<= 4,096 B` sync cap.)*

## Package Verification (Off-GPU)

- `pnpm --filter @arcward/audio exec biome check --write src/`: `464` files clean (`0` errors).
- `pnpm --filter @arcward/audio typecheck`: `0` errors.
- `pnpm --filter @arcward/audio test:node`: **`100/100` files / `614/614` tests passed** (`28.53 s`, including `src/wasm-artifacts.test.ts` `41/41`).
- `pnpm --filter @arcward/audio bench`: **`2/2` files / `57/57` benchmarks passed** (`16.20 s`).
