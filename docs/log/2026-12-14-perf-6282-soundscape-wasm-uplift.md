# Session Log — 2026-12-14: Optimize `packages/audio/src/soundscape` WASM path (`#6282`)

- **Issue:** `#6282` (`perf(audio/soundscape): eliminate per-chunk JS copy loops, redundant SVF Math.tan recomputes, and grain-split round-trips in WASM path`)
- **PR:** `#6286` (`Closes #6282`)
- **Branch:** `antigravity/perf-6282-soundscape-wasm-uplift`
- **Owned scope:** `packages/audio/src/soundscape/**`, `docs/log/2026-12-14-perf-6282-soundscape-wasm-uplift.md`

## Baseline & Paired Measurements (`packages/audio/src/dsp-core.bench.ts`)

- **Snapshot baseline (`docs/perf/public-benchmarks-snapshot.json`):** `core-dsp [4096f block]: soundscape`: `3,163.9 us` TS vs `2,741.4 us` WASM (`1.154x`).
- **Paired BEFORE (`origin/main@0afdf33a8`) vs AFTER (`antigravity/perf-6282-soundscape-wasm-uplift`):**
  - `core-4096 soundscape`:
    - Before: TS `3,832.9 us`, WASM `275.8 us` (`13.89x`)
    - After (2 runs): TS `3,505.9 / 3,481.4 us`, WASM **`224.4 / 228.0 us`** (`15.63x / 15.27x`, **`-17.3%` to `-18.6%`** WASM latency)
  - `core-128 soundscape` (`budget < 2,667 us` quantum):
    - Before: TS `147.56 us` (`5.53%`), WASM `17.78 us` (`0.67%`, `8.30x`)
    - After (2 runs): TS `138.63 / 129.7 us`, WASM **`15.32 / 14.2 us`** (`0.57% / 0.53%`, `9.05x / 9.13x`, **`-13.8%` to `-20.1%`** WASM latency)
  - `core-4096 soundscape/reverb`:
    - Before: TS `117.3 us`, WASM `66.8 us` (`1.76x`)
    - After (2 runs): TS `115.7 / 113.4 us`, WASM **`61.0 / 60.4 us`** (`1.90x / 1.88x`, **`-8.7%` to `-9.6%`**)
  - `core-128 soundscape/reverb`:
    - Before: TS `3.87 us`, WASM `2.85 us` (`1.36x`)
    - After (2 runs): TS `3.75 / 3.91 us`, WASM **`2.36 / 2.35 us`** (`1.59x / 1.66x`, **`-17.2%`**)
- **WASM module size:** `soundscape-kernel.wasm` = **`3,487 B`** (`<= 4,096 B`, `609 B` headroom, `0` host imports, bounded 1-page memory, Fixed-Width `v128` SIMD only).

## Changes Implemented

1. **`packages/audio/src/soundscape/wasm/soundscape-kernel.wat` (+ rebuilt `.wasm` & `bytes.ts`):**
   - Extended `renderDryBlock(frames, startFrame)` so sub-chunks execute directly at `[startFrame .. startFrame + frames)` inside `bufL`/`bufR` without intermediate JS copying.
   - Kept `SVF Quad 0/1/2` state/coefficients (`ic1`, `ic2`, `a1`, `a2`, `a3`) in `v128` WASM locals inside `$frameLoop` via pure-register `$stepSvf4v`, flushing once post-loop.
   - Vectorized `SVF Quad 1` (`hiss` + `foliage`) stereo/mono dry accumulation using precomputed `$lfoMix1` and `f32x4` shuffle-add, eliminating per-sample layer branches.
   - Guarded `$stepChorus4` attack envelope `f32x4.div` + `$sin4_rad` with `v128.any_true($atkMask)`.
2. **`packages/audio/src/soundscape/wasm/runtime.ts` & `wasm/index.ts`:**
   - Added `syncSoundscapeWasmSvf` / `syncWasmSvfStereo` with `SoundscapeSvfCache` on `SoundscapeWasmInstance` to skip redundant `Math.tan` / `Math.exp` calls when cutoffs are unchanged (resetting on deactivation).
   - Added pre-allocated `bufLChunks` / `bufRChunks` (`4 x 1024` subarrays), `copyBlockToSoundscapeWasm`, `copyBlockFromSoundscapeWasm`, and `applyDryLimiterOut`.
3. **`packages/audio/src/soundscape/reverb.ts`:**
   - Added `CaveReverb.processBlockOut(...)` reading from `bufL`/`bufR` (via pre-allocated chunks) and writing FDN outputs directly to `left`/`right`, eliminating `fdn.outL -> bufL -> left` double copying (`processBlock` delegates cleanly).
4. **`packages/audio/src/soundscape/voice.ts` (`1,259 <= 1,314` LOC):**
   - Routed `#renderWasm` through `syncSoundscapeWasmSvf`, outer `blockChunk` (`128` when ramping `caveW`, `4,096` steady state), inner grain-spawn sub-steps via `w.renderDryBlock(step, localOff)`, and single `processBlockOut` / `copyBlockFromSoundscapeWasm` output pass.
   - Updated `#spawnDrip` / `#spawnChorusGrain` active counts in WASM linear memory so `$stepDrip4` / `$stepChorus4` skip idle frames cleanly.
5. **`packages/audio/src/soundscape/wasm/wasm.test.ts`:**
   - Added regression tests covering `renderDryBlock(64, 64)` offset preservation, `4096f`/`6000f` multi-chunk determinism, and SVF deactivation/reactivation parity vs TS fallback.

## Verification

- `pnpm --filter @arcward/audio exec vitest run --project node src/soundscape/ src/wasm-artifacts.test.ts`: `9/9` files, `72/72` tests passed (`1.24 s`).
- `pnpm --filter @arcward/audio exec vitest bench --run --project "node (bench)" src/dsp-core.bench.ts -t "soundscape"`: paired BAAB gains verified above.
- Full `CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict` pending on exact head below.
