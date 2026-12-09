# 2026-12-09 — Traversal Feel PR B: Suit Boost-Hop -> Glider Handoff & Craft/Glider Dynamic FOV (Refs #331)

- **Tool / model:** Antigravity (`gemini-4-neon`), agent `m2-craft`
- **Branch:** `antigravity/feat-sim-traversal-feel-craft-glider`
- **Scope:** `packages/sim/src/craft/{control,system}.ts`, `packages/sim/src/player/system.ts`, `packages/sim/src/thermals/{system,traversal-feel-craft-glider.test}.ts`

## What changed

Completes **Traversal Feel PR B** strictly behind `?flags=traversal-feel` (100% dormant/bit-exact when off):

1. **Seamless Flat-Ground & Suit Boost-Hop -> MV2 Glider Launch (`craft/control.ts`, `craft/system.ts`, `thermals/system.ts`):**
   - Lowers glider deploy AGL threshold from `3.0 m` -> **`1.1 m`** under `?flags=traversal-feel` so a flat-ground `Space` -> `Space` sprint/walk jump (`1.35–1.65 m` apex) deploys the MV2 Glider directly.
   - Adds a zero-allocation same-tick `SuitGlideHandoff` bridge in `craft/control.ts`: while airborne in a Tier-1 Suit boost-hop (`order: 120`, `aglM >= 1.1 m`, `airDensity > 0`) with `?flags=ring-thermals,traversal-feel`, holding `Space` near/past apex (`velH <= 1.0 m/s`) or tapping `Space` once below chain-dash energy yields the Suit dash cleanly to `thermals` (`order: 125`) on the very same tick, preserving full `18+ m/s` horizontal velocity into soaring.
2. **Velocity-Driven Dynamic FOV for Glider, Suit Dash, Flycycle & Ship (`craft/system.ts`, `thermals/system.ts`, `player/system.ts`):**
   - Drives `stepDynamicFov(view, speedMps, dtS, reducedMotion)` (`+0°..+9°`, `tau ~= 180 ms`) across Suit dash, Glider, Flycycle, and Ship, clamping strictly to `0°` under either craft/thermals `reducedMotion` or `?flags=reduced-motion` / `setTraversalFeelReducedMotion(world, true)`.
   - Added `setGliderControllingView` / `isGliderControllingView` in `craft/control.ts` and stopped `player/system.ts` from clobbering `view.fovRad` on craft/glider ticks (fixing a per-tick FOV reset when mounted).

## Checks & measurements

- `node tools/check/src/cli.ts`: **all 14 checks PASS**
- `biome check` (`5` files): **0 issues**
- `tsc -p packages/sim/tsconfig.json --noEmit`: **0 errors**
- `@arcward/sim` Node Vitest (`src/{craft,thermals,player,fly}`): **16/16 files, 153/153 tests PASS** (`traversal-feel PR B flycycle+thermals+FOV = 13.16 us/tick` via `measureBudget` vs `150 us` real budget)
