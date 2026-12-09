# 2026-12-09 — Harden `packages/sim/src/{player,water}` WASM, capsule, placement, and water guards

Tool / model: `antigravity gemini-4-neon` (swarm worker `@waterfalls`)  
Branch: `antigravity/fix-sim-player-water-guards`

## What changed

Strictly inside `packages/sim/src/player/{wasm,capsule,place,system,wasm.test,capsule.test,place.test}.ts` and `packages/sim/src/water/{controller,state,system,water.test}.ts` (100% disjoint from all open PRs; zero `.wat`/`.wasm` binary, `packages/core`, or lockfile edits):

1. **`player/wasm.ts`**:
   - Refreshes cached typed-array views via `bindRuntimeViews()` if `exports.mem.buffer` changes.
   - Validates nullish arrays/state/TypedArrays, integer/finite `count` and `ticks` (rejecting `NaN` and `> 2^31 - 1` i32 truncation), `heightM`/`radiusM`/`h0`/`cH`/`jumpPeriod` finiteness, and wraps all 4 WASM calls (`considerHemisphereBatch`, `evalWalkableNormalsBatch`, `stepCapsuleFlatBatch`, `evalRimClearance`) in `try/catch` for clean pure-TS fallback.

2. **`player/capsule.ts`**:
   - Sanitizes `velS`/`velU`/`velH`, `moveS`/`moveU`, and `gravityG` *before* the `stepCapsuleFlatBatch` WASM fast path (eliminating unsanitized `NaN`/`Infinity` entering WASM) and wraps `stepCapsuleFlatBatch` in `try/catch`.
   - Guards nullish `state`/`ground`/`pos`/`normal`/`hit`, fixes `maybeRebase()` `NaN` comparison (`!(Math.abs(...) <= REBASE_DISTANCE_M)`), guards `evalHeight()` against `ts0 + carry` float64 overflow and subnormal `tiles <= 0`, and caps `createHeightFieldGround.sweepCapsule()` `steps` at `MAX_SWEEP_STEPS = 4096` (preventing multi-billion/infinite-step worker hangs on extreme sweep distances).

3. **`player/place.ts` & `player/system.ts`**:
   - Guards nullish `opts`/`target`/`ground`/`ring` and isolates throwing `ground.heightAt()`, `ground.sweepCapsule()`, `water.waterAt()`, and `groundFor(sharedRingContext(ring))`.

4. **`water/{controller,state,system}.ts`**:
   - Guards nullish `world`/`capsule`/`ground`/`move`/`ring`, float64 overflow on `footH = origin.h + localH` and `velS`/`velU`, throwing `ground.heightAt()`/`sweepCapsule()`/`water.waterAt()`/`createWater()`, and isolates `obs.count()` telemetry.

## Verification

- `node tools/check/src/cli.ts`: PASS
- `./node_modules/.bin/biome check packages/sim/src/player packages/sim/src/water`: PASS
- `@arcward/sim` `tsc --noEmit`: PASS
- Node `vitest run --project node src/player/ src/water/`: PASS
