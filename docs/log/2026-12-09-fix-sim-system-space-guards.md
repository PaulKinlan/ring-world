# 2026-12-09 — Harden `@arcward/sim` `system-space` orbit, ports, state, WASM bridge & tick guards

- **Agent:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/fix-sim-system-space-guards`

## What changed

Hardened all runtime, orbital kinematics, rim-port lookup, WASM bridge, and tick entry points in `packages/sim/src/system-space/` while preserving bit-exact WASM/TS parity on normal ring parameters:

1. **`packages/sim/src/system-space/wasm/index.ts`**:
   - Refreshed `memF64` view if `exports.mem.buffer` changes, invalidating cached ring/ports uploads.
   - Guarded nullish `kernel`/`ring`/`ring.star`/`ring.light`/`ports`, unknown `light.kind`, and non-finite ring/port/`clockTimeS` scalars before writing linear memory, and wrapped `kernel.updateFrame()` in `try/catch`.
2. **`packages/sim/src/system-space/orbit.ts`**:
   - Guarded nullish `ring`/`star`/`light`/`frame`/`pos`/`out` and unknown `light.kind`.
   - Added overflow-safe `safePhaseAngle()` and component-wise `ts0` wrap fallback for extreme `clockTimeS = 1e308`, `luminositySun = 1e308`, and `ts0 = 1e308` (preserving exact fast paths on normal values).
3. **`packages/sim/src/system-space/ports.ts`**:
   - Guarded nullish `ring`/`pos`/`out`, non-finite `widthM`/`rimWallHeightM`/`circumferenceM`/`spinMps`, and prototype-key `ring.condition` via `Object.hasOwn(CONDITION_FACTOR, ...)`.
   - Switched `nearestRimPortInto()` from `ds * ds + du * du + dh * dh` (which overflowed to `Infinity` and returned `port: null` on large distances) to overflow-safe `Math.hypot(ds, du, dh)`.
4. **`packages/sim/src/system-space/state.ts` & `system.ts`**:
   - Guarded nullish `world`/`options`/`controls`/`ring.star.colorRGB`, non-string `targetRingName` in `requestInterRingJump()`, throwing `ringKey()`, and non-finite `widthM`/`radiusM`/`spinMps`/`rotationS` in launch/orbital/trajectory math.
   - Added `canUseSystemSpaceWasm()` guard, clamped `trajCount` to `[0, SYSTEM_SPACE_TRAJECTORY_SAMPLES]`, and wrapped `tickWithWasm()` WASM calls in `try/catch` with clean TS fallback.
5. **Tests (`system-space.test.ts`, `wasm/wasm.test.ts`)**:
   - Added deterministic regression tests covering every guard and extreme WASM->TS fallback.

## Verification

- `node tools/check/src/cli.ts`: PASS (layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports)
- `pnpm --filter @arcward/sim typecheck`: PASS (`tsc --noEmit -p tsconfig.json`)
- `pnpm --filter @arcward/sim exec biome check src/system-space/`: PASS (`10` files, `0` issues)
- `pnpm --filter @arcward/sim exec vitest run src/system-space/system-space.test.ts src/system-space/wasm/wasm.test.ts`: PASS (`2/2` files, `11/11` tests; `WASM=0.340 us vs TS=1.072 us [3.16x]`, `idle=0.0280 us/tick`, `active=0.513 us/tick` vs `150 us` budget)
