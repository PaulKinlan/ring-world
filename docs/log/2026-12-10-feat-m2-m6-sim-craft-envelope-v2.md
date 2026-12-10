# M2/M6 Atmospheric-to-Orbital Craft Flight Envelope & O'Neill Safe Landing Sim v2 (`packages/sim/src/craft/**`)

- **Tool / Model:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Date:** 2026-12-10
- **Branch:** `antigravity/feat-m2-m6-sim-craft-envelope-v2`
- **Refs:** `#331`, `#2219`, `#1411` (M2/M6 Sim Craft Envelope v2 `#4849`)

## What Changed
1. **Zero-Alloc Atmospheric-to-Orbital Flight Envelope (`packages/sim/src/craft/envelope.ts`):**
   - Added `createCraftFlightEnvelopeSample()` + `evaluateCraftFlightEnvelopeInto(ring, altitudeM, speedMps, out)` smoothly blending aerodynamic lift vs RCS thruster authority (`aeroAuthority` / `rcsAuthority`) across `0 m -> craftAirThicknessM -> 50 km`, variable ring gravity (`0.2g..2.5g`), vacuum rings, and M6 orbital handoff (`orbitalHandoffReady`).
   - Enforces O'Neill cylinder interior ceiling (`<= 0.85 * R`) and axial low-g docking regime (`oneill-axial-lowg`) with radial centrifugal gravity falloff (`1 - h / R`).
2. **O'Neill Option B Even `6`/Odd `3` (`3L+3W`) Safe Landing Advisor (`envelope.ts`, `public.ts`):**
   - Added `resolveCraftOptionBBandPairs`, `isCraftPosOverOptionBWindow`, and zero-alloc `evaluateCraftLandingZone(ring, pos, outSafeTouchdownPos?)` warning when descending toward glass bays and returning the signed shortest circumferential nudge (`lateralNudgeSM`) + safe Land Strip touchdown `RingPos` (`phase = 0.25`).

## Verification
- `node tools/check/src/cli.ts`: **PASS (17/17 incl. `determinism`, `layers`, `exports`, `pr-quality-guards`)**
- `biome check packages/sim/src/craft/`: **PASS (`31` files, `0` issues)**
- `tsc -p packages/sim/tsconfig.json --noEmit`: **PASS (`0` errors)**
- `@arcward/sim` Node Vitest (`src/craft/` incl. all 3 WASM kernels): **PASS (`9/9` files, `65/65` tests, `2.76 s`)**
  - `evaluateCraftFlightEnvelopeInto`: **`0.178 us/call`** (`factor = 1.00`, budget `< 50 us` real / `< 500 us` 10x CI cap)
  - `stepCraft`: `flycycle = 0.52 us`, `ship = 0.31 us`; `planChordHop`: `0.00129 ms`
