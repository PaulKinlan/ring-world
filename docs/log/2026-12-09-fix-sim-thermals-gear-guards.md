# 2026-12-09 — Harden `@arcward/sim` thermals & gear guards

- **Tool / Model:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Branch:** `antigravity/fix-sim-thermals-gear-guards`
- **Scope (11 files, zero `.wat`/`.wasm` binary, `packages/core`, or lockfile edits):**
  - `packages/sim/src/thermals/wasm/index.ts`
  - `packages/sim/src/thermals/field.ts`
  - `packages/sim/src/thermals/glide.ts`
  - `packages/sim/src/thermals/state.ts`
  - `packages/sim/src/thermals/system.ts`
  - `packages/sim/src/thermals/thermals.test.ts`
  - `packages/sim/src/thermals/wasm/wasm.test.ts`
  - `packages/sim/src/gear/catalog.ts`
  - `packages/sim/src/gear/system.ts`
  - `packages/sim/src/gear/gear.test.ts`
  - `docs/log/2026-12-09-fix-sim-thermals-gear-guards.md`

## What changed

### `packages/sim/src/thermals/`
- **`wasm/index.ts`**:
  - Added detached `exports.mem.buffer` view refresh (`refreshViewsIfDetached()`), invalidating `residentListRef` if linear memory grows or detaches.
  - Guarded nullish `columns`/`pos`/`out`/`tuning` and nullish `col?.pos` holes in `packColumnsRange()`, plus nullish `columns` in `markThermalColumnsUpdated()`.
  - Validated finite scalar parameters and i32-safe integer bounds on `centerCell`/`spanCells` (`<= 65_536`)/`cellCount` (`1..0x7fffffff`) before calling `scanRimCascadeSide` (preventing silent `| 0` i32 truncation and huge-span hangs), clamped returned `count` to `[0, THERMALS_WASM_MAX_COLS]`, and wrapped all WASM export calls in `try/catch` for clean TS fallback.
- **`field.ts`**:
  - Fixed extreme `pos.ts0` overflow in `collectThermalColumns()` by using `safePosAbsSM(pos, C)` (wrapping `pos.ts0` modulo `tilesPerRing` before `* TILE_BASE_M`, matching `evaluateThermalField()`).
  - Bounded cascade scan span (`MAX_CASCADE_SCAN_SPAN_CELLS = 16_384`), switched rim-cascade and column radial checks to overflow-safe `Math.hypot()` / normalized radial distance, guarded nullish `spec`/`spec.light`/`plates`/`artificial`/`pos`/`out`/`tuning`/`columns` holes, and isolated throwing `featuresNear()` & `@arcward/light` calls.
- **`glide.ts`, `state.ts`, `system.ts`**:
  - Guarded nullish `state`/`pos`/`ring`/`ground`/`water`/`thermal`/`controls`/`tuning`/`world`/`world.flags`/`world.view`/`world.input`/`world.clock`.
  - Isolated throwing `ground.heightAt()`, `ground.sweepCapsule()`, `water.waterAt()`, `customFeatureSource()`, `sharedRingContext()`, and `obs.event()` calls (always resetting glider active state before telemetry in `endGlide()`).
  - Guarded `altAglM` subtraction overflow and switched column refresh distance check to overflow-safe `Math.hypot(ds, du)`.

### `packages/sim/src/gear/`
- **`catalog.ts`**: guarded nullish `spec`, throwing `groundSurveyRangeM()`, and non-finite range outputs in `computeGearSurveyRangeM()`.
- **`system.ts`**: guarded nullish `world`/`world.flags`/`world.view`/`world.clock`/`opts`/non-string `opts.label`/`survival.hazards`, rejected `Array.isArray(snapshot)` in `importGearSnapshot()`, and isolated `obs.event()` throws across all gear mutations.

## Verification

- `pnpm exec biome check packages/sim/src/thermals packages/sim/src/gear`: **PASS** (`16` files, `0` issues).
- `pnpm --filter @arcward/sim exec tsc -p tsconfig.json --noEmit`: **PASS**.
- `node tools/check/src/cli.ts`: **PASS**.
- `pnpm --filter @arcward/sim exec vitest run --project node src/thermals/thermals.test.ts src/thermals/wasm/wasm.test.ts src/gear/gear.test.ts`: **3/3 files, 26/26 tests PASS** (`1.93 s`):
  - `[sim-thermals-wasm] scanRim24km`: `WASM=2.45 us vs TS=5.25 us (2.15x, factor=1.00)`.
  - `[sim-thermals-wasm] 113-col field`: `WASM=2.38 us vs TS=6.10 us (2.56x, real budget 50 us)`.
  - `[sim-ring-thermals]` steady-state: `2.69 us/tick` (real budget `50 us`).
  - `[sim-gear]` tick (active suit): `0.00017 ms/call` (real budget `0.15 ms`).
