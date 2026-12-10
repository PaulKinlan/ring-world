# 2026-12-10 — M2 Flying Craft Spawn, Autopilot Cruise & Terrain-Clearance Polish (#5416, Refs #331, #2219)

- **Agent:** `m2-craft` (`[antigravity gemini-4-neon]`)
- **Branch:** `antigravity/feat-m2-craft-spawn-cruise-clearance-polish`
- **Scope (`11` files):**
  - `packages/sim/src/craft/envelope.ts`
  - `packages/sim/src/craft/envelope.test.ts`
  - `packages/sim/src/craft/public.ts`
  - `packages/sim/src/craft/state.ts`
  - `packages/sim/src/craft/system.ts`
  - `packages/sim/src/craft/system.test.ts`
  - `apps/web/src/craft/envelope-bridge.ts`
  - `apps/web/src/craft/envelope-bridge.test.ts`
  - `apps/web/src/craft/controller.ts`
  - `apps/web/src/craft/craft.browser.test.ts`
  - `docs/log/2026-12-10-feat-m2-craft-spawn-cruise-clearance-polish.md`

## Summary of Changes

1. **Defaulted O'Neill Option B `3L+3W` Parity (`packages/sim/src/craft/envelope.ts`, `apps/web/src/craft/envelope-bridge.ts`):**
   - Updated `resolveCraftOptionBBandPairs` and `resolveWebCraftOptionBBandPairs` to normalize omitted/defaulted `bands` on `generator === 'oneill-banded-v1'` -> `3` pairs (`3L+3W`) alongside even (`bands: 6`) and odd (`bands: 3`), while preserving Option A (`bands < 2`) and open rings at `0`.
2. **Smooth Summon Hover-Settle & Automatic Atmospheric Terrain-Clearance Floor (`packages/sim/src/craft/{envelope,state,system,public}.ts`):**
   - Summoning `Personal Ship` from foot launches cleanly to `SHIP_SUMMON_CLEARANCE_M = 4.5 m` (or `12.0 m` over Option B glass bays; clamped `<= 0.85 * R` on O'Neill cylinders) with a `650 ms` vertical hover-settle damping window (`summonSettleS`).
   - Added zero-allocation `evaluateCraftCruiseSafetyInto` wired into `packages/sim/src/craft/system.ts`: samples predictive look-ahead support along velocity (`<= 35 m` / `0.35 s`) and provides critically damped atmospheric terrain-clearance lift (`SHIP_CRUISE_CLEARANCE_FLOOR_M = 6.0 m`, strictly skipped when `descend` is held or in vacuum `rho <= 0.05`), O'Neill Option B `3L+3W` glass-bay clearance floor (`3.5 m` flycycle / `12.0 m` ship) + gentle hands-off Land Strip lateral guidance, and `<= 0.85 * R` interior ceiling clamp, preserving 100% bit-exact WASM `stepCraft` / `live-kernel.wasm` parity.
3. **Zero Velocity / FOV / Input Leaks on Pause, Dismount & Autopilot Handoff (`packages/sim/src/craft/{state,system}.ts`, `apps/web/src/craft/{envelope-bridge,controller}.ts`):**
   - `resetOnPause` (switching to `Fly` or running Autopilot / `world.path`) now zeroes `velS/velU/velH`, clears `summonSettleS`, and releases `setCraftControllingView(world, false)` so paused craft never leaks stale velocity into audio/UI.
   - `dismountCraft` resets `world.view.fovRad = DEFAULT_FOV_RAD` when `traversal-feel` is active.
   - `apps/web/src/craft/controller.ts` dispatches bubbling `CRAFT_FLIGHT_ENVELOPE_EVENT` (`bubbles: true`) and `CRAFT_AUTOPILOT_HANDOFF_EVENT` (`yield-autopilot` / `craft-dismounted`), and listens passively (`{ passive: true }`, `WeakSet<Event>`-deduplicated `doc + win`, detached in `stop()`) to `FLIGHT_AUTOPILOT_STATE_EVENT` so engaging Autopilot dismounts mounted craft cleanly without fighting over `view.mode`/`view.pos`.

## Verification

- `./node_modules/.bin/biome check packages/sim/src/craft/ apps/web/src/craft/`: **43 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/sim/tsconfig.json --noEmit`, `apps/web/tsconfig.json --noEmit`, `apps/web/tsconfig.node.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/sim` Node Vitest (`src/craft/`): **9/9 files, 67/67 PASS (`5.32 s`)**
  - `evaluateCraftCruiseSafetyInto`: **`0.300 us/call`** (`factor = 1.00`, budget `< 50 us`)
  - `evaluateCraftFlightEnvelopeInto`: **`0.200 us/call`** (`factor = 1.00`, budget `< 50 us`)
  - `stepWorld` full craft tick: `flycycle = 10.63 us/tick`, `ship = 10.89 us/tick` (budget `< 100 us`)
  - `wasm.test.ts` + `wasm/live.test.ts` + `chord/wasm/wasm.test.ts`: **100% PASS**
- `@arcward/web` Node Vitest (`src/craft/` + `src/skeleton/bundle-diet.test.ts`): **6/6 files, 26/26 PASS (`2.89 s`)** (`sampleWebCraftEnvelopeInto = 0.164 us/call`)
- `@arcward/web` real Chromium (`src/craft/craft.browser.test.ts`): **1/1 file, 1/1 PASS (`3 ms`)**
- `./node_modules/.bin/vite build apps/web`: **PASS (`2,119` modules, `2.21 s`)**
