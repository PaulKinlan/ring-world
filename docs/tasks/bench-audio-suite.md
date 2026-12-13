---
id: bench-audio-suite
title: "Pure JS/TS-first and WASM-vs-TS AudioWorklet DSP & residency benchmark suite across @arcward/audio (72k LOC, 41 WASM kernels)"
milestone: M4
wave: 38
package: packages/audio
owns:
  - packages/audio/src/**/*.bench.ts
  - packages/audio/package.json
depends_on: []
critical_path: false
size: M
design:
  - 08-performance-and-observability.md
  - 25-audio.md
  - 64-perf-dashboard-and-hill-climbing.md
  - 70-llm-wasm-decision-framework.md
---

## Goal

Benchmark all `@arcward/audio` pure-JS/TS synthesis, spatial mixing, soundscape scheduling, and all `41` checked-in AudioWorklet `.wasm` DSP kernels (`72,030` runtime TS LOC, `0` `.bench.ts` files today) against the hard real-time `128`-sample AudioWorklet render quantum (`2.667 ms` at `48 kHz`, target `< 0.5 ms` combined CPU headroom to prevent underruns). Benchmark pure JS/TS DSP fallbacks FIRST across every voice and mixer so we know objectively which of the `41` voices actually need WASM, which ones run well inside budget in pure JS/TS, how much compile/instantiate latency spikes the audio thread on voice activation, and how per-voice vs. singleton linear memory behaves.

## Consumes

- Existing `@arcward/audio` DSP voices, soundscape engine, spatial mixer, reverb, ambience, music, footsteps (`footsteps-kernel`, currently the repo's only disposable WASM!), chimes, stings, echo-stones, biome ambience packs, and `worklet` / `unified-worklet` processors.
- Each audio module's pure-TS fallback toggle (e.g., `set*WasmDisabledForTest` / fallback DSP path).

## Produces

- `packages/audio/src/dsp-core.bench.ts`: pure-JS/TS vs. WASM `128`-frame (`48 kHz`) and `4096`-frame block benchmarks for core continuous voices (`ambience`, `music`, `soundscape/reverb`, `biome-ambience`, `footsteps`, `chimes`, `stings`, `echo-stones`, `weather`, `soaring-wind`, `water`, `fauna`) plus pure-TS mixing/panning/scheduling overhead.
- `packages/audio/src/biome-voices.bench.ts`: systematic sweep across all remaining biome/feature AudioWorklet voices (all `41` `.wasm` kernels) measuring pure-TS block time, WASM block time, speedup ratio, cold decode/compile/instantiate ms, linear memory pages, `N_amortize` (in render quanta and wall-clock seconds at `375` quanta/s), and residency class (`per-voice` vs. `singleton` vs. `disposable` vs. `tree-shaken`).
- `packages/audio/package.json`: additive `"bench": "vitest bench --run"` script.

## Steps

1. Enumerate all `@arcward/audio` pure-TS synthesis/mixing modules and all `41` `.wasm` DSP modules (noting the `4` currently tree-shaken kernels: `worklet/wind`, `unified-worklet`, `rim-ascender`, `salar-saltflats`).
2. Write `dsp-core.bench.ts` benchmarking pure-TS DSP first, then WASM DSP, at real AudioWorklet quantum size (`128` stereo frames @ `48 kHz`), asserting zero NaN/denormal outputs via checksum sinks.
3. Write `biome-voices.bench.ts` iterating across all biome DSP voices to generate a complete 41-voice pure-JS/TS vs. WASM decision table (`µs / 128-frame quantum`, `% of 2.67 ms quantum`, cold compile spike ms, `N_amortize`, linear pages, and `WAT_KEEP` vs. `JS_WINS_REVERT` candidate flag).
4. Add `"bench"` to `packages/audio/package.json` without altering dependencies or `pnpm-lock.yaml`.
5. Run `pnpm --filter @arcward/audio bench`, `tsc --noEmit`, `biome check`, and `@arcward/audio` Node tests; record full 41-voice results in `docs/log/YYYY-MM-DD-bench-audio-suite.md`.

## Definition of done

- `pnpm --filter @arcward/audio bench` runs cleanly in Node (`< 60 s`) with zero WebAudio browser dependency required.
- Every core pure-TS audio path AND all `41` WASM-backed voices have measured pure-JS/TS and WASM `128`-frame quantum timings, cold compile latencies, and `N_amortize` break-even seconds.
- Clearly identifies any AudioWorklet WASM voices where pure JS/TS already stays `< 20 µs / quantum` (`< 1%` of real-time budget) or where cold compile spikes risk an audio glitch.
- Zero edits outside `packages/audio/src/**/*.bench.ts` and `packages/audio/package.json` (plus work log).
- `pnpm check --strict` passes on the PR head.

## Out of scope

- Modifying audio DSP runtime code, `.wat`/`.wasm` binaries, or AudioWorklet registration (benchmarks only).
- Editing `packages/core` or `tools/bench`.
