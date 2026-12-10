# 2026-12-10 — 24th Procedural AudioWorklet `builders-gate` (`arcward-builders-gate`, M6 Orbital Vacuum Hush, Builders' Gate Harmonic Choir & Rim Launch Rail)

**Agent / Model:** `m2-audio` (`[antigravity gemini-4-neon]`)
**Branch:** `antigravity/feat-audio-builders-gate`

## What changed
Adds the **24th registered procedural AudioWorkletProcessor** (`arcward-builders-gate`) for M6 Beyond the Ring — System Space, Rim Launch Ports & Builders' Inter-Ring Jump Gates inside `packages/audio/src/builders-gate/{types,engine,worklet,start,public,builders-gate.test}.ts`, registered in `packages/audio/src/{index.ts,worklets.test.ts,workbench.test.ts}` (`23 -> 24` processors):

1. **4 Procedural M6 Acoustic Layers (`BuildersGateEngine`):**
   - **Builders' Gate Celestial Harmonic Choir:** 4-partial ring-seed-tuned choir (`resolveBuildersGateChoirFreqs` via `ringPaletteFromSeed`, stereo-panned toward `gatePan` with slow breathing LFO).
   - **Orbital Cabin Vacuum-Boundary Hush:** ultra-calm pressurized spacecraft cabin air floor (`290 Hz` TPT SVF bandpass) + subtle `62 Hz` gyro floor contrasting the absolute exterior silence of space.
   - **Rim Launch Port Magnetic Rail Resonance:** electromagnetic coil fundamental + 3rd harmonic rising smoothly `55 -> 180 Hz` with `speedFactor`.
   - **Polyphonic Gate-Transit Harmonic Surge (`triggerHarmonicSurge`):** fixed 4-voice zero-alloc ring-tuned cascade when crossing a Builders' Gate threshold (strictly vacuum-gated).
2. **Strict Vacuum Honesty & DSP Hygiene:**
   - Unpressurized exterior EVA in vacuum (`!cabinPressurized && airDensity <= 0.005`) immediately drains surges and outputs exact `0.0000` silence (`exteriorVacuumSilent: true`).
   - `45 ms` de-zippering, `flushDenormal`, C1 soft-knee limiter, `monoAudio`, WCAG `reducedMotion`, `bigint`-safe `normalizeBuildersGateSeed`, and `AudioDirector`-compatible `startBuildersGate` (evicts rejected `addModule`, stops node on `connect()` throw, resolves pending `statsWaiters` on idempotent `stop()`, never closes caller `ctx`).

## Measurements & Checks
- `node tools/check/src/cli.ts`: **17/17 PASS** (including `exports`, `pr-quality-guards`)
- `./node_modules/.bin/biome check packages/audio/src/`: **294 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/audio/tsconfig.json --noEmit`: **0 errors**
- `./node_modules/.bin/vitest run --root packages/audio --project node`: **59/59 files, 352/352 PASS (`3.46 s`, `24/24` AudioWorklets)**
- **Rule-9 CPU (`measureBudget`):** `raw = 0.0298 ms`, `normalised = 0.0298 ms` (`factor = 1.00`, well under `< 0.05 ms` real budget!)
