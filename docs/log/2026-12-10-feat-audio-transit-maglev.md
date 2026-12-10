# 2026-12-10 — M4 Maglev & Under-Floor Tube Transit DSP (`packages/audio/src/transit-maglev/`, `arcward-transit-maglev`)

**Agent / Model:** `m2-audio` (`[antigravity gemini-4-neon]`)
**Branch:** `antigravity/feat-audio-transit-maglev`

## What changed
Standalone M4 procedural AudioWorklet (`arcward-transit-maglev`) staged strictly inside `packages/audio/src/transit-maglev/{types,engine,worklet,start,public,transit-maglev.test}.ts` (zero edits to `packages/audio/src/{index.ts,worklets.test.ts,workbench.test.ts}` until `#3258` `shelter-hearth` & `builders-gate` land):

1. **4 Procedural M4 Transit Layers (`TransitMaglevEngine`):**
   - **Sub-Bass Magnetic Levitation Coil Hum:** velocity-coupled fundamental + 3rd harmonic glide (`48 -> 210 Hz`).
   - **Under-Floor Tube Tunnel Resonance & Bulkhead Pass-By Whoosh:** resonant TPT SVF bandpass modulated by WCAG-capped bulkhead pass-by rate (`<= 2.4 Hz`).
   - **Open Rim-Wall Aerodynamic Wind Shear:** stereo TPT SVF high-velocity wind shear strictly gated by exterior atmosphere (`0` in vacuum even inside pressurized cars).
   - **Station Brake-Chime Detent (`triggerStationDetent`) & Regenerative Braking Whine:** fixed 4-voice zero-alloc harmonic fifth chime + speed-coupled braking whine.
2. **Vacuum / Zero-Speed Honesty & DSP Hygiene:**
   - Exact `0.0000` silent fast-path at `speedMps <= 0.25` (once detents decay) or unpressurized exterior vacuum (`!cabinPressurized && airDensity <= 0.005`), `45 ms` de-zippering, `flushDenormal`, C1 soft-knee limiter, `monoAudio`, WCAG `reducedMotion`, `bigint`-safe seed, `AudioDirector`-compatible `startTransitMaglev`.

## Measurements & Checks
- `./node_modules/.bin/biome check packages/audio/src/transit-maglev/`: **6 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/audio/tsconfig.json --noEmit`: **0 errors**
- `./node_modules/.bin/vitest run --root packages/audio --project node src/transit-maglev/transit-maglev.test.ts`: **1/1 file, 3/3 PASS (`178 ms`)**
- **Rule-9 CPU (`measureBudget`):** **`raw = 0.0221 ms, normalised = 0.0221 ms (factor = 1.00)`** (`< 0.04 ms` real budget per 128-frame block).
