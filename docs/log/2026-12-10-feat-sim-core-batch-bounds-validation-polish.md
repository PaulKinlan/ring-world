# 2026-12-10: Harden `@arcward/sim/core` batch buffer bounds, int32 counts, and lifecycle validation

- **Author:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Branch:** `antigravity/feat-sim-core-batch-bounds-validation-polish`
- **Scope (`11` files):**
  - `packages/sim/src/core/pos.ts`
  - `packages/sim/src/core/look.ts`
  - `packages/sim/src/core/path.ts`
  - `packages/sim/src/core/world.ts`
  - `packages/sim/src/core/sim.ts`
  - `packages/sim/src/core/systems.ts`
  - `packages/sim/src/core/input.ts`
  - `packages/sim/src/core/pos.test.ts`
  - `packages/sim/src/core/path.test.ts`
  - `packages/sim/src/core/sim.test.ts`
  - `docs/log/2026-12-10-feat-sim-core-batch-bounds-validation-polish.md`

## What changed

1. **Batch output-buffer `RangeError` & `count | 0` overflow fixes (`pos.ts`, `look.ts`, `path.ts`):**
   - `wrapPosBatch`, `wrapAngleBatch`, `integrateLookBatch`, and `evalPathTrajectoryBatch` previously did not clamp `count` / `stepCount` against caller output typed-array lengths (`outTs0.length`, `outS.length`, `outAngles.length`, `outYaw.length`, `outPitch.length`, `out.{ts0,s,u,h,yaw,pitch}.length`), causing `.set(...)` to throw `RangeError: offset is out of bounds` whenever an output buffer was shorter than the requested count.
   - Replaced `count | 0` (which wrapped counts `>= 2^31` negative) with finite positive `Math.floor(count)` clamping and guarded nullish input/output buffers cleanly.
   - `evalPathTrajectoryBatch` now validates every keyframe with `isValidKeyframe` before invoking the WASM or TS loop.
   - Preserved 100% bit-exact WAT/WASM parity (`0` edits to `.wat`/`.wasm` binaries).
2. **Zero-alloc `teleport` & defensive world/path guards (`world.ts`, `path.ts`, `pos.ts`, `look.ts`):**
   - `teleport` now copies into `world.view.pos` and wraps in-place instead of allocating `{ ...pos }`, while rejecting array `pos` and nullish `world`/`world.view`.
   - `createWorld` tolerates nullish/non-iterable `flags` and filters non-string entries; `setRing` rejects nullish/non-object/array `spec`; `setMode`, `copyPos`, `wrapPos`/`wrapPosTs`, and `applyLook`/`applyLookTs` guard nullish targets.
   - `startPath`, `stepPath`, and `stepPathTs` reject array keyframes/pos, empty `keyframes`, non-positive/non-finite `circumferenceM`, non-finite `path.ticks`, and missing `outbox`.
3. **Tick/system/input validation (`sim.ts`, `systems.ts`, `input.ts`):**
   - `stepWorld` and `copyInput` guard nullish operands, skip nullish/non-callable system entries, and recover non-finite `world.tick`.
   - `orderSystems` rejects non-finite `s.order` (which previously broke deterministic sorting), invalid/empty `s.name`, and non-function `s.tick`, and guards nullish `modules`.
   - `discretePressCount` guards nullish `input`/`cur`/`prev` and falls back to the button rising edge when press counters are non-finite.

## Verification

- `./node_modules/.bin/biome check packages/sim/src/core/{pos,look,path,world,sim,systems,input}.ts packages/sim/src/core/{pos,path,sim}.test.ts`: **10 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/sim/tsconfig.json --noEmit` & `apps/web/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/vitest run --root packages/sim --project node src/core/`: **6/6 files, 41/41 PASS (`1.45 s`)**
  - `sim tick (clock + fly)`: **`1.01 us`** (vs `500 us` budget)
  - `wrapPosBatch(512)`: **`0.0034 ms`** (`11.34x` WASM), `integrateLookBatch(512)`: **`0.0042 ms`** (`6.72x` WASM), `evalPathTrajectoryBatch(512)`: **`0.0141 ms`** (`7.81x` WASM)
