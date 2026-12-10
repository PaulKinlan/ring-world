# 2026-12-10 — Sim Thermals & MV2 Glider O'Neill Option B Safety & Clean Exit Polish (`packages/sim/src/thermals/**`)

- **Agent:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Branch:** `antigravity/feat-sim-thermals-optionb-landing-polish`
- **Scope (`6` files):** `packages/sim/src/thermals/{field.ts,glide.ts,system.ts,public.ts,thermals.test.ts}` + this log. Strictly disjoint from `packages/core`, `packages/sim/src/index.ts`, `packages/sim/src/player/`, `packages/sim/src/craft/`, `apps/web/`, and `pnpm-lock.yaml`.

## What Changed

1. **Defaulted O'Neill Option B `3L+3W` multi-tile `absS(pos)` thermal honesty (`field.ts`, `public.ts`):**
   - Exported zero-alloc `resolveThermalOptionBBandPairs(spec)` (normalizing even `6`, odd `3`, and omitted/non-finite `bands` on `ends === 'caps'` + `generator === 'oneill-banded-v1'` -> `3` pairs; Option A `bands < 2` and open rings -> `0`), multi-tile wrap-safe `isThermalPosInOneillWindow(spec, pos)` (`1.5%` seam margin), and `resolveThermalOptionBLandNudgeDir(spec, pos)`.
   - Suppressed open-ring rim-wall spill-over cascades on closed O'Neill cylinders (`spec.ends === 'caps'`) and filtered out feature thermal columns over Option B glass skylight bays in place (zero alloc, preserving 100% bit-exact `thermals-kernel.wasm` parity).
   - Over Option B transparent glass skylight bays, `evaluateThermalField` keeps `airDensity` and `effectiveG` physically honest while setting surface boundary-layer lift to `0` (`dominantSource = 'none'`).
2. **O'Neill Option B glass-bay glider safety cushion & gentle Land Strip guidance (`glide.ts`, `public.ts`):**
   - Added `GLIDER_OPTION_B_WINDOW_FLOOR_M = 4.0` and `GLIDER_OPTION_B_WINDOW_NUDGE_MPS2 = 5.5`: when gliding in atmosphere over an Option B glass skylight bay without manual `dive`, applies a smooth critically-damped upward cushion above the glass floor and gentle hands-off circumferential drift toward the nearest solid Land Strip.
3. **Zero stale velocity, dynamic FOV, or view-control leaks on glider exit (`system.ts`):**
   - Fixed invalid-ring geometry path (`system.ts`) to release `setGliderControllingView(world, false)`.
   - Cleared stale pre-glide `playerState` velocity (`velS`, `velU`, `velH`) and synced `grounded` on clean glider `touchdown` / `water` handoff so resuming foot physics never injects a stale pre-glide fall spike.
   - Restored `view.fovRad = DEFAULT_FOV_RAD` under `?flags=traversal-feel` when gliding ends via touchdown, water plunge, teleport, fly/path yield, flag disable, or invalid ring (while preserving craft dynamic FOV when yielding directly to craft).

## Verification

- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/biome check packages/sim/src/thermals/`: **13 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/sim/tsconfig.json --noEmit`: **0 errors**
- `@arcward/sim` Node Vitest (`src/thermals/` + `src/soaring/`): **5/5 files, 34/34 PASS (`1.47 s`)**
  - `thermals/wasm/wasm.test.ts`: **4/4 PASS** (`scanRim24km WASM = 2.29 us (2.23x)`, `113-col field WASM = 2.73 us (2.26x)`, bit-exact TS/WASM parity)
  - `thermals/thermals.test.ts`: **17/17 PASS** (`evaluateThermalField + stepThermalGlide = 3.39 us/tick`, real budget `50 us`)
  - `thermals/traversal-feel-craft-glider.test.ts`: **5/5 PASS** (`flycycle + thermals + FOV = 10.03 us/tick`)
