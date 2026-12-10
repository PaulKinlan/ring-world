# 2026-12-10 — 27th Procedural AudioWorklet `excavation-bed` (`packages/audio/src/excavation-bed/`, `arcward-excavation-bed`)

**Agent / Model:** `m2-audio` (`[antigravity gemini-4-neon]`)
**Branch:** `antigravity/feat-audio-excavation-bed`

## What changed
Adds and registers the **27th procedural AudioWorklet** (`arcward-excavation-bed`) in `packages/audio/src/excavation-bed/{types,engine,worklet,start,public,excavation-bed.test}.ts` (M5 Excavation, Stratum Fracture, Builder-Alloy Resonance & O'Neill Option B Glass-Bay Protection):

1. **4 Stratum-Coupled Excavation Layers (`ExcavationBedEngine`):**
   - **Stratum Surface Crunch Bandpass:** tailored frequency & Q profiles across `soil` (soft granular loam `420 Hz`), `basalt` (crisp resonant clink `1,250 Hz`), `calcite` (hollow karst chime `1,680 Hz`), and `builderAlloy` (harmonic metallic ring `2,150 Hz`), darkened smoothly with excavation depth (`0..200 m`).
   - **Airborne Dust Scatter:** stereo high-mid TPT SVF dust scatter strictly muted to `0` in vacuum (`airDensity <= 0.005`).
   - **Solid-Conducted Tool Vibration & Builder-Alloy Fifth Shimmer:** conducts cleanly at attenuated level even in hard vacuum while actively excavating.
   - **Fixed 4-Voice Zero-Alloc Fracture & Option B Glass-Guard Pool:** `triggerFractureBurst(stratum, strength, pan)` + `triggerGlassGuardPing(strength, pan)` (`880 Hz + 1,318.5 Hz` crystalline perfect fifth when hitting O'Neill Option B structural glass bays).
2. **Vacuum / Idle Honesty & DSP Hygiene:**
   - Exact `0.0000` silent fast-path when idle (`digIntensity <= 0.01`, once voices decay), `45 ms` de-zippering, `flushDenormal`, C1 soft-knee limiter, `monoAudio`, WCAG `reducedMotion`, `bigint`-safe seed, `AudioDirector`-compatible `startExcavationBed`.

## Measurements & Checks
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/biome check packages/audio/src/`: **352 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/audio/tsconfig.json --noEmit`: **0 errors**
- FULL `@arcward/audio` Node Vitest (`--root packages/audio --project node`): **72/72 files, 411/411 PASS (`16.64 s`, all `27/27` AudioWorklets registered & verified)**
- **Rule-9 CPU (`measureBudget`):** **`raw = 0.0138 ms, normalised = 0.0138 ms (factor = 1.00)`** (`< 0.04 ms` real budget per 128-frame block).
