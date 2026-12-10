# 2026-12-10 — Sim Gear Defaulted Option B 3L+3W Beacon Safety, Ship Pressurization Preservation, Alert Sync & Degenerate-Ring Repair Guards

- **Tool / Model:** Antigravity (`m2-craft`, `[antigravity gemini-4-neon]`)
- **Branch:** `antigravity/feat-sim-gear-optionb-suit-hygiene-polish`
- **Related issues:** Refs #1422, #2219
- **Owned files (`6` files, strictly `packages/sim/src/gear/**` + this new log):**
  - `packages/sim/src/gear/option-b.ts` (new pure leaf)
  - `packages/sim/src/gear/system.ts`
  - `packages/sim/src/gear/index.ts`
  - `packages/sim/src/gear/public.ts`
  - `packages/sim/src/gear/gear.test.ts`
  - `docs/log/2026-12-10-feat-sim-gear-optionb-suit-hygiene-polish.md`

## What changed

1. **Pure leaf Option B `3L+3W` & overflow-safe circumferential wrap (`option-b.ts`, `index.ts`, `public.ts`):**
   - Added `resolveGearOptionBBandPairs` (resolving `ends === 'caps'` + even `bands: 6`, odd `bands: 3`, or defaulted `generator === 'oneill-banded-v1'` with omitted/non-finite `bands` to `3` pairs, while preserving explicit Option A `bands < 2 -> 0` and open rings `0`).
   - Added overflow-safe `wrapGearAbsS`, `normaliseGearPosSafe` (pre-wrapping `pos.ts0` modulo `circumferenceM / TILE_BASE_M` so large safe tile indices `|ts0| <= 1e15` never lose sub-metre precision), and `isGearPosOnOptionBWindow`.
2. **Option B glass-bay beacon rejection & snapshot hygiene (`system.ts`):**
   - `deployShelterBeacon` normalizes via `normaliseGearPosSafe` and rejects O'Neill Option B transparent glass-bay targets with `{ ok: false, reason: 'invalid-target' }` **before** consuming `'shelter-beacon'`.
   - `importGearSnapshot` normalizes via `normaliseGearPosSafe` and filters out saved beacons located over an O'Neill Option B glass bay (clearing `activeBeaconId` & survival shelter when dangling).
3. **Personal Ship pressurization preservation, live alert recomputation, HUD sync & degenerate-ring repair guards (`system.ts`):**
   - `clearAppliedPressurized` checks `getCraftState(world)` so unequipping `'pressurized-rim-suit'` or disabling `sim-gear` while seated inside a mounted pressurized Personal Ship (`craft.mounted && craft.tier === 'ship'`) never clobbers `survival.pressurized = true`.
   - `system.tick` mirrors suit stats (`pressurized`, `climbGripFactor`, `warmthProtection`) onto `hudDetail` with zero allocations and recomputes `survival.alert = computeAlertLevel(survival)` whenever suit life-support restores air/warmth or clears `hypoxia`/`chilled`.
   - `repairTransitRelayWithGear` and `repairArtificialLightRelay` reject degenerate rings (`!isValidRingSpec(world.ring)`) with `{ ok: false, reason: 'invalid-target' }` **before** consuming `'transit-relay-kit'` or `'conduit-cell'`.

## Verification & measurements

- `./node_modules/.bin/biome check packages/sim/src/gear/`: **7 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/sim/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/vitest run --root packages/sim --project node src/gear/ src/survival/survival.test.ts`: **2/2 files, 17/17 tests PASS** (`902 ms`):
  - `src/gear/gear.test.ts`: **9/9 PASS** — `tick(active suit) normalised=0.00014 ms/call` (real budget `<= 0.15 ms`)
  - `src/survival/survival.test.ts`: **8/8 PASS** — `tick normalised=0.00085 ms/call` (real budget `<= 0.20 ms`)
