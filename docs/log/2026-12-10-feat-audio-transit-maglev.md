# 2026-12-10 — 25th Procedural AudioWorklet `maglev-transit` (`packages/audio/src/maglev-transit/`, `arcward-transit-maglev`)

**Agent / Model:** `m2-audio` (`[antigravity gemini-4-neon]`)
**Branch:** `antigravity/feat-audio-transit-maglev`

## What changed
Registers the **25th procedural AudioWorklet** (`arcward-transit-maglev`) in `packages/audio/src/maglev-transit/{types,engine,worklet,start,public,transit-maglev.test}.ts`, regenerates `packages/audio/src/index.ts`, and registers the processor in `packages/audio/src/{worklets.test.ts,workbench.test.ts}` (`24 -> 25` registered AudioWorklets; zero edits to `packages/core`, `pnpm-lock.yaml`, or existing WASM kernels):

1. **4 Procedural M4 Transit Layers (`TransitMaglevEngine`):**
   - **Sub-Bass Magnetic Levitation Coil Hum:** velocity-coupled fundamental + 3rd harmonic glide (`48 -> 210 Hz`).
   - **Under-Floor Tube Tunnel Resonance & Bulkhead Pass-By Whoosh:** resonant TPT SVF bandpass modulated by WCAG-capped bulkhead pass-by rate (`<= 2.4 Hz`).
   - **Open Rim-Wall Aerodynamic Wind Shear:** stereo TPT SVF high-velocity wind shear strictly gated by exterior atmosphere (`0` in vacuum even inside pressurized cars).
   - **Station Brake-Chime Detent (`triggerStationDetent`) & Regenerative Braking Whine:** fixed 4-voice zero-alloc harmonic fifth chime + speed-coupled braking whine.
2. **Vacuum / Zero-Speed Honesty & DSP Hygiene:**
   - Exact `0.0000` silent fast-path at `speedMps <= 0.25` (once detents decay) or unpressurized exterior vacuum (`!cabinPressurized && airDensity <= 0.005`), `45 ms` de-zippering, `flushDenormal`, C1 soft-knee limiter, `monoAudio`, WCAG `reducedMotion`, `bigint`-safe seed, `AudioDirector`-compatible `startTransitMaglev`.

## Measurements & Checks
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/biome check packages/audio/src/`: **300 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/audio/tsconfig.json --noEmit`: **0 errors**
- FULL `@arcward/audio` Node Vitest (`--root packages/audio --project node`): **60/60 files PASS (`25/25` AudioWorklets)**
- **Rule-9 CPU (`measureBudget`):** **`raw = 0.0221 ms, normalised = 0.0221 ms (factor = 1.00)`** (`< 0.04 ms` real budget per 128-frame block).
