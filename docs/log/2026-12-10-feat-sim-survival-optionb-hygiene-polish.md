# 2026-12-10 — Sim Survival Option B Defaulted 3L+3W, Dry Glass/Vacuum Drinking Honesty, Land-Strip Respawn & Overflow-Safe Light Polish

- **Tool / Model:** Antigravity (`m2-craft`, `[antigravity gemini-4-neon]`)
- **Branch:** `antigravity/feat-sim-survival-optionb-hygiene-polish`
- **Related issues:** Refs #1329, #2219, #4763
- **Owned files (`7` files, strictly `packages/sim/src/survival/**` + this new log):**
  - `packages/sim/src/survival/exposure.ts`
  - `packages/sim/src/survival/system.ts`
  - `packages/sim/src/survival/index.ts`
  - `packages/sim/src/survival/public.ts`
  - `packages/sim/src/survival/exposure.test.ts`
  - `packages/sim/src/survival/survival.test.ts`
  - `docs/log/2026-12-10-feat-sim-survival-optionb-hygiene-polish.md`

## What changed

1. **Defaulted O'Neill Option B (`oneill-banded-v1`) `3L+3W` parity & overflow-safe multi-tile wrap (`exposure.ts`, `index.ts`, `public.ts`):**
   - Updated `resolveSurvivalOptionBBandPairs` (and widened optional `generator` typing on `isSurvivalPosOnOptionBWindow`, `evaluateSurvivalExposureInto`, `evaluateSurvivalGatherYield`) so O'Neill banded cylinders (`ends === 'caps'` + `generator === 'oneill-banded-v1'`) with omitted or non-finite `bands` resolve to `3` land/window pairs instead of `0`, while preserving explicit Option A (`bands: 1 -> 0`) and open rings (`0`).
   - Added pure overflow-safe `wrapSurvivalAbsS(pos, circumferenceM)` (pre-wrapping `pos.ts0` modulo `circumferenceM / TILE_BASE_M` before `floorMod`) plus finite-position and finite-margin guards in `isSurvivalPosOnOptionBWindow`.
   - Exported `isSurvivalVacuumRing` so `exposure.ts` and `system.ts` share the exact same vacuum atmosphere threshold (`< 0.08`).
   - Hardened `evaluateSurvivalExposureInto` with `safeClamp01` so `NaN` / `±Infinity` input fields (`wetness`, `sunVisible`, `enclosureFactor`, `hearthWarmth`) never poison thermal exposure outputs.
   - Added zero-allocation `snapSurvivalPosToLandStripInto(ring, pos, out, margin?)` to relocate O'Neill Option B glass-bay / retaining-wall-seam coordinates onto the nearest safe Land Strip interior while preserving `u` and `h`.
2. **Dry glass-bay & vacuum freshwater honesty, safe shelter respawn, and overflow-safe light sampling (`system.ts`):**
   - `drinkFreshwater` now fails closed (`false`) with zero `waterAt` queries when standing over an O'Neill Option B glass bay or on a vacuum ring (unless `allowCanteen === true`), and wraps `activeWater(world)?.waterAt(...)` in `try/catch`.
   - `system.tick` suppresses phantom surface-water wading and crouch-drinking over Option B glass bays and vacuum rings, couples Option B glass-bay sunlit/eclipsed radiant shift (`sunVisible * 5.5 - (1 - sunVisible) * 4.0`) into `biomeHeatC` when `envOverride.biomeHeatC` is unset, guards `isNearShelter` against degenerate `circumferenceM <= 0`, and wraps `lightAtInto` with overflow-safe `wrapSurvivalAbsS` and `try/catch`.
   - `respawnAtShelter` snaps fallback/glass-bay respawn coordinates onto the nearest safe Land Strip on O'Neill Option B cylinders via zero-alloc `snapSurvivalPosToLandStripInto`, zeroes stale player velocity (`velS`, `velU`, `velH`) and sets `grounded = true`, and resets dynamic `world.view.fovRad` back to `DEFAULT_FOV_RAD`.
3. **Zero WASM churn:** `packages/sim/src/survival/wasm/survival-kernel.wasm` and `model.ts` stay untouched (`0-ULP` bit-exact parity preserved).

## Verification & measurements

- `./node_modules/.bin/biome check packages/sim/src/survival/`: **13 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/sim/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/vitest run --root packages/sim --project node src/survival/ src/gear/gear.test.ts`: **4/4 files, 24/24 tests PASS** (`1.14 s`):
  - `src/survival/wasm/wasm.test.ts`: **4/4 PASS** — `horizon(10x1000): wasm=0.1464ms ts=0.2957ms (2.02x raw)` | `batch(10x512): wasm=0.1511ms ts=1.3927ms (9.22x raw)` (budgets: `<= 1.0 ms` real / `<= 10.0 ms` CI 10x and `<= 0.20 ms` real / `<= 2.0 ms` CI 10x)
  - `src/survival/exposure.test.ts`: **3/3 PASS** — `evaluateSurvivalExposureInto=0.211us/call` (budget `50 us`)
  - `src/survival/survival.test.ts`: **9/9 PASS** — `tick normalised=0.00102 ms/call` (budget `0.2 ms`)
  - `src/gear/gear.test.ts`: **8/8 PASS** — `tick(active suit) normalised=0.00015 ms/call` (budget `0.15 ms`)
