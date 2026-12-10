# M5 Survival Thermal Exposure, Shelter Coupling, Option B Glass & Variable-G Sim v2 (`packages/sim/src/survival/**`)

- **Tool / Model:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Date:** 2026-12-10
- **Branch:** `antigravity/feat-m5-sim-survival-v2`
- **Refs:** `#1329`, `#331`, `#2219` (M5 Survival Sim v2 `#4763`)

## What Changed
1. **Zero-Alloc Thermal-Exposure & Shelter-Enclosure Warmth Coupling (`packages/sim/src/survival/exposure.ts`):**
   - Added `createSurvivalExposureSample()` + `evaluateSurvivalExposureInto(ring, pos, inputs, out)` coupling `enclosureFactor`, `hearthWarmth`, Insulated Cloak (`+6.5 °C`, `45%` wind-chill cut), Ember Torch (`+4.0 °C`), wetness cooling, and vacuum/pressurized-dome honesty (`atmosphere.density < 0.08` vs pressurized cabin `20 °C / 1.0 air`).
2. **O'Neill Option B Even `6`/Odd `3` (`3L+3W`) Glass-Strip Exposure (`exposure.ts`):**
   - Added `resolveSurvivalOptionBBandPairs` & `isSurvivalPosOnOptionBWindow` enforcing zero organic foraging/water/timber on transparent glass bays plus elevated radiant solar/night thermal swing & hydration load.
3. **Variable-Gravity (`0.2g..2.5g`) Traversal Stamina & Foraging/Salvage Yield Tables (`exposure.ts`, `index.ts`, `public.ts`):**
   - Added `computeGravityTraversalCost` (`0.2g..2.5g` stamina drain, jump height factor, high-G strain `> 1.35g`) and `SURVIVAL_GATHER_YIELD_TABLE` + `evaluateSurvivalGatherYield` (condition-scaled `builder-salvage` on `failing`/`weathered` rings, Option B glass & vacuum guards).

## Verification
- `node tools/check/src/cli.ts`: **PASS (17/17 incl. `determinism`, `layers`, `exports`, `pr-quality-guards`)**
- `biome check packages/sim/src/survival/`: **PASS (`13` files, `0` issues)**
- `tsc -p packages/sim/tsconfig.json --noEmit`: **PASS (`0` errors)**
- `@arcward/sim` Node Vitest (`src/survival/` incl. WASM): **PASS (`3/3` files, `14/14` tests)**
  - `evaluateSurvivalExposureInto`: **`0.126 us/call`** (`factor = 1.00`, budget `< 50 us` real / `< 500 us` 10x CI cap)
  - `sim-survival tick`: **`0.00082 ms/call`**, WASM `batch(10x512)`: **`0.1456 ms`** (`9.42x` speedup)
