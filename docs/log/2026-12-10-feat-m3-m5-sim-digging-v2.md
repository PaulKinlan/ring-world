# M3/M5 Digging & Excavation Sim v2 (`packages/sim/src/digging/**`)

- **Tool / Model:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Date:** 2026-12-10
- **Branch:** `antigravity/feat-m3-m5-sim-digging-v2`
- **Refs:** `#1329`, `#331`, `#2219` (M3/M5 Digging Sim v2 `#4793`)

## What Changed
1. **O'Neill Option B Glass-Hull & Bedrock Floor Excavation Guard (`packages/sim/src/digging/excavation.ts`, `system.ts`):**
   - Added `resolveDigOptionBBandPairs` (normalizing even `bands: 6` & odd `bands: 3` -> `3L+3W`, `0` on open rings & Option A cylinders), `isDigPosOnOptionBWindow` (including brush-radius angular clearance), and `evaluateDigSiteSafety` (blocking transparent glass bays, hull bedrock `< -32 m`, and rim-wall boundaries `< 24 m`).
   - Wired `isDigPosOnOptionBWindow` directly into `applyDigOp` (`reason: 'option-b-window'`) so runtime excavation can never breach O'Neill Option B glass strips.
2. **Deterministic Stratum & Salvage Yield Table (`excavation.ts`):**
   - Added `DIG_STRATUM_YIELD_TABLE`, `classifyDigStratum` (depth + generator biome aware: karst/cenote calcite, volcanic basalt, deep `>= 18 m` Builders' undercroft alloy/salvage), and `evaluateDigExcavationYield` (condition-scaled salvage for M5 `?flags=survival`).
3. **Zero-Alloc Overhang & Cave-Breach Stability Solver (`excavation.ts`, `public.ts`):**
   - Added `createDigStabilitySample()` + `evaluateDigStabilityInto` accounting for variable ring gravity (`0.2g..2.5g`), rock stratum hardness, roof thickness, horizontal span width, and cave proximity (`stable | caution | collapse-risk`, `caveBreachImminent`, `braceRecommended`).

## Verification
- `node tools/check/src/cli.ts`: **PASS (17/17 incl. `determinism`, `layers`, `exports`, `pr-quality-guards`)**
- `biome check packages/sim/src/digging/`: **PASS (`8` files, `0` issues)**
- `tsc -p packages/sim/tsconfig.json --noEmit`: **PASS (`0` errors)**
- `@arcward/sim` Node Vitest (`src/digging/`): **PASS (`2/2` files, `24/24` tests, `1.11 s`)**
  - `evaluateDigStabilityInto`: **`0.016 us/call`** (`factor = 1.00`, budget `< 50 us` real / `< 500 us` 10x CI cap)
  - `digging.tick idle`: **`0.02 us/tick`**, `dig apply warm (r=2m)`: **`0.13 ms`**
