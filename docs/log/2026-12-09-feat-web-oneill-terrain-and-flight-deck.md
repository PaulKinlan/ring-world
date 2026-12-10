# 2026-12-09 — O'Neill Cylinder Native Terrain Relief, Strip-Center Spawn & Physics-Accurate Flight Deck (`#2219`, `#331`)

**Agent:** `m2-craft` (`[antigravity gemini-4-neon]`)

## What was done

1. **Native O'Neill Cylinder Terrain Relief & Land-Strip Center Spawn (`apps/web/src/oneill-cylinder/boot.ts`, `boot.test.ts`):**
   - Removed the obsolete pre-PR-2 `oceanFraction: Math.max(base.oceanFraction, 0.85)` override on `island-three` and `island-three-banded` now that live `WorldGenerator` dispatch (`#2535`) invokes `oneill-habitat-v1` (Option A) and `oneill-banded-v1` (Option B), which natively bound interior relief to `<= 0.15 * R` (`~400 m` on Island Three).
   - Fixed a `4×` spawn-azimuth bug in `applySelection` where `ts0` and `s` divided by `256` instead of `TILE_BASE_M` (`64`), placing `island-three-banded` (`pose.sFrac = 1 / 12`) at `sNorm = 1 / 48` near the strip boundary instead of dead-center in Land Strip 0 (`sNorm = 1 / 12`, `30°`).
   - Verified and documented why `terrainSafeCircumference: true` (`C = 262,144 m`) remains required until `packages/render/src/terrain/{select,pass}.ts` derive a dynamic CDLOD root level below `MAX_TILE_LEVEL = 12` (currently `tilesAround(12, 20_480)` throws because `20,480 / 262,144` is non-integer).
2. **O'Neill Cylinder Physics-Accurate Flight Deck (`apps/web/src/flight-deck/telemetry.ts`, `ui.ts`, `flight-deck.test.ts`):**
   - Wired `@arcward/sim`'s closed-cylinder physics (`effectiveGravityAt`, `coriolisAcceleration`, `axialMicrogravityState`, `isClosedCylinderPhysics` from `#2505` & `#2566`) into `computeFlightDeckTelemetry`.
   - On closed cylinders (`ends === 'caps'`), `effectiveG` tapers linearly toward `0 g` at the central spin axis (`g(h) = g_rim * (R - h) / R`, modulated by spinward velocity shift), `coriolisSpinwardMps2` / `coriolisTotalMps2` match the exact right-handed rotating cylinder frame, and additive `isCylinder`, `cylinderAxisRadiusM`, and `microgravityZone` fields report axial proximity.
   - Added `'microgravity'` (`MICROGRAVITY / AXIS`) envelope status (`effectiveG < 0.15` inside closed cylinders, suppressing aerodynamic stall warnings in near-zero-g flight), WCAG-AA badge styling, `AXIS r <m>` readout in the gravity/Coriolis card, and polite status announcement.
   - Preserved 100% open-ring telemetry parity and cold-boot bundle diet (`flight-deck` remains lazy-loaded behind `?flags=flight-deck`).

## Verification

- `node tools/check/src/cli.ts`: PASS (15/15)
- `biome check apps/web/src/oneill-cylinder/ apps/web/src/flight-deck/`: PASS (0 issues)
- `tsc -p apps/web/tsconfig.json --noEmit` & `tsc -p apps/web/tsconfig.node.json --noEmit`: PASS (0 errors)
- `@arcward/web` Node Vitest (`src/oneill-cylinder/boot.test.ts`, `src/flight-deck/flight-deck.test.ts`, `src/skeleton/bundle-diet.test.ts`): PASS
- `vite build apps/web`: PASS
