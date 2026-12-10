# 2026-12-10 — `sim/maneuvers` (`#102`): Option B Glass-Bay Gate Exclusion, Overflow-Safe `ts0` Gate Crossing, Lockout & Nullish/Sparse Batch Guards

- **Agent / Model:** `m2-craft` (`[antigravity gemini-4-neon]`)
- **Branch:** `antigravity/feat-sim-maneuvers-optionb-hygiene-polish`
- **Refs:** `#331`, `#2219`

## What changed

Strictly inside `packages/sim/src/maneuvers/**` (zero edits to `packages/core`, `packages/sim/src/index.ts`, `.wat`/`.wasm` binaries, or other packages):

1. **Option B & overflow-safe circumferential helpers ([`packages/sim/src/maneuvers/overdrive.ts`](../../packages/sim/src/maneuvers/overdrive.ts), [`packages/sim/src/maneuvers/public.ts`](../../packages/sim/src/maneuvers/public.ts)):**
   - Exported `MANEUVER_OPTION_B_WINDOW_MARGIN = 0.04`, `resolveManeuverOptionBBandPairs` (even `6 -> 3`, odd `3 -> 3`, omitted/`NaN` `bands` on `ends: 'caps'` + `oneill-banded-v1` -> `3`, Option A `bands < 2` / open -> `0`), overflow-safe `wrapManeuverAbsS`, `wrapManeuverDeltaS`, and `isManeuverPosOnOptionBWindow`.
2. **Boost-gate Option B exclusion, overflow-safe `ts0` wrap & lockout hardening:**
   - Upgraded `checkBoostGatePass` to guard nullish `prevPos`/`currPos`/`gate`/`gate.pos`, accept an optional backwards-compatible 5th `ring` parameter excluding Option B transparent glass-bay gates (`isManeuverPosOnOptionBWindow`), and compute `pDs`/`cDs` via overflow-safe `wrapManeuverDeltaS`.
   - Hardened `recordBoostGatePass` against `NaN` or backward `state.totalTimeS` so retrigger lockout never poisons or gets stuck.
3. **Nullish & sparse-batch guards with `0-ULP` WASM parity:**
   - Guarded `computeCoolingRatePerS`, `computeSonicConeTelemetryInto`, `resetCraftManeuverState`, `triggerBoostPulse`, `triggerBarrelRoll`, `triggerSplitSTurn`, `stepCraftManeuversInto`, and zero-alloc `stepCraftManeuversBatch` (module-level `maneuverBatchValidIndices: Int32Array`) against nullish/sparse inputs without modifying `.wat`/`.wasm`.
4. **Regression tests ([`packages/sim/src/maneuvers/maneuvers.test.ts`](../../packages/sim/src/maneuvers/maneuvers.test.ts)):**
   - Added coverage for Option B band normalization, glass-bay gate exclusion, huge safe-integer `ts0` gate crossings, `NaN`/backward lockout recovery, nullish API calls, and sparse batch slots.

## Verification & measurements

- `./node_modules/.bin/biome check packages/sim/src/maneuvers/`: **8 files, 0 issues**.
- `./node_modules/.bin/tsc -p packages/sim/tsconfig.json --noEmit` & `apps/web/tsconfig.json --noEmit`: **0 errors**.
- `./node_modules/.bin/vitest run --root packages/sim --project node src/maneuvers/`: **2/2 files, 13/13 PASS** (`0-ULP` WASM parity; `stepCraftManeuversInto (1000 ticks) = 0.332 ms` vs `1.0 ms` budget; `126-craft batch wasm = 48.82 us vs ts = 65.25 us`).
- `node tools/check/src/cli.ts`: **17/17 PASS**.
