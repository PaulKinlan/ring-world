# 2026-12-10: Harden `@arcward/sim/player` extreme `ts0` delta wrapping, array guards & nullish world safety

- **Author:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Branch:** `antigravity/feat-sim-player-overflow-nullish-hygiene-polish`
- **Scope (`6` files):**
  - `packages/sim/src/player/capsule.ts`
  - `packages/sim/src/player/place.ts`
  - `packages/sim/src/player/system.ts`
  - `packages/sim/src/player/public.ts`
  - `packages/sim/src/player/system.test.ts`
  - `docs/log/2026-12-10-feat-sim-player-overflow-nullish-hygiene-polish.md`

## What changed

1. **Overflow-safe circumferential helpers (`packages/sim/src/player/capsule.ts`, `public.ts`):**
   - Added and exported `wrapPlayerAbsS(pos, circumferenceM)` and `wrapPlayerDeltaS(from, to, circumferenceM)`, preserving exact `floorMod`/`deltaPosS` fast-paths on canonical coordinates while falling back to modular `TILE_BASE_M` arithmetic on extreme `ts0 = 1e308` / `s = 1e308` or non-tile-quantised cylinder circumferences.
   - Switched `wrapOrSanitise` and `createHeightFieldGround` penetration resolution from `normalisePos` to in-place overflow-safe `wrapPos`.
   - Replaced raw `deltaPosS` calls in `ringPosToLocal`, `createFlatGround.sweepCapsule`, `createHeightFieldGround.sweepCapsule`, and `posChangedExternally` with `wrapPlayerDeltaS` (treating non-finite deltas in `posChangedExternally` as external teleports instead of silently returning `false`).
2. **Array & nullish operand guards (`capsule.ts`, `place.ts`, `system.ts`):**
   - Rejected arrays cleanly in `isFiniteRingPos`, `sanitiseRingPos`, `localToRingPos`, `resolvePlacement` (`target` & `opts`), and `placePlayer` (`opts`).
   - Guarded `localToRingPos` and `ringPosToLocal` against nullish `origin` / `out`.
   - Upgraded `shiftPos` in `place.ts` from `normalisePos` to overflow-safe `wrapPos`.
   - Added `isWorldObject(world)` (`world != null && typeof world === 'object' && !Array.isArray(world)`) guarding WeakMap/runtime helpers (`getPlayerGround`, `setPlayerGround`, `getPlayerState`, `getTraversalFeelState`, `setTraversalFeelWalkPace`, `placePlayer`, `resetRuntimeOnRingDetach`) and `playerSystem.tick` (`!world.view?.pos || !world.input?.cur`).
3. **Regression tests (`packages/sim/src/player/system.test.ts`):**
   - Added unit coverage for `ts0 = 1e308` in `wrapPlayerAbsS`, `wrapPlayerDeltaS`, `ringPosToLocal`, `createFlatGround.sweepCapsule`, and `resolvePlacement`, plus array/nullish guards across `isFiniteRingPos`, `localToRingPos`, `ringPosToLocal`, `resolvePlacement`, `getPlayerState`, `getPlayerGround`, `getTraversalFeelState`, `setPlayerGround`, `setTraversalFeelWalkPace`, `placePlayer`, and `playerSystem.tick`.

## Verification

- `./node_modules/.bin/biome check packages/sim/src/player/{capsule,place,system,public,system.test}.ts`: **5 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/sim/tsconfig.json --noEmit` & `apps/web/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/vitest run --root packages/sim --project node src/player/`: **5/5 files, 63/63 PASS (`1.33 s`)**
  - `wasm.test.ts`: **6/6 bit-exact parity PASS**
  - `player controller tick (hilly ground)`: **`20.11 us`**; `traversal-feel hilly sprint tick`: **`39.50 us`** (vs `300 us` budget)
