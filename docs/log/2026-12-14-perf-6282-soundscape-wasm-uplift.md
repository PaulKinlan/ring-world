# Session Log — 2026-12-14: Optimize `packages/audio/src/soundscape` WASM path (`#6282`)

- **Issue:** `#6282` (`perf(audio/soundscape): eliminate per-chunk JS copy loops, redundant SVF Math.tan recomputes, and grain-split round-trips in WASM path`)
- **Branch:** `antigravity/perf-6282-soundscape-wasm-uplift`
- **Owned scope:** `packages/audio/src/soundscape/**`, `docs/log/2026-12-14-perf-6282-soundscape-wasm-uplift.md`

## Baseline (`docs/perf/public-benchmarks-snapshot.json`)

- `core-dsp [4096f block]: soundscape`: `3,163.9 us` pure-TS vs `2,741.4 us` WASM (`1.154x`)
- `soundscape-kernel.wasm`: `3,168 B` (`928 B` headroom below `4,096 B`)

## Diagnosis & Plan

1. **SVF cutoff caching (`voice.ts`):** Cache previous smoothed filter cutoffs (`#rimHz`, `#rimLobe`, `#hissHz`, `#foliageHz`, `#craftHz`) before calling `setWasmSvfCoeff(...)` so steady-state `Math.tan` calls are skipped when coefficients have not changed (resetting caches on deactivation).
2. **Eliminate JS `for` element-copy loops (`voice.ts`):** Replace per-sample JS `for` loops into/out of `bufL` / `bufR` with `TypedArray.prototype.set` / `.subarray`.
3. **Eliminate redundant `bufL`/`bufR` -> `fdn.inL`/`fdn.inR` intermediate copies (`voice.ts`, `reverb.ts`):** Reuse views / direct FDN handoff cleanly when `reverbActive` runs on multi-frame blocks, and consolidate grain-split chunking without breaking deterministic sample-accurate chorus/drip scheduling.
4. **Compact `soundscape-kernel.wat` (`<= 4,096 B`):** Investigate batching `f32x4` stereo dry accumulation / `flushTanh` cleanly within the `928 B` headroom while maintaining `<= 1e-6` / exact test parity.

## Verification

- Pending implementation and post-`[chromium-slot]` `dsp-core.bench.ts` BAAB measurements + `pnpm check --strict`.
