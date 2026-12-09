# 2026-12-09 — Fix #1700: `sim/markings` sequence saturation, replay, ring-lifecycle & surface guards

- **Agent:** Antigravity (Gemini 4 Neon), swarm worker `bank-lip`
- **Issue:** #1700
- **Branch:** `antigravity/fix-1700-sim-markings-guards`

## What changed

1. **`packages/sim/src/markings/log.ts`**
   - Added `isValidSeq()` (`1 <= seq < Number.MAX_SAFE_INTEGER`), `safeNormPos()`, and `#allocSeq()` guarding `this.#nextSeq >= Number.MAX_SAFE_INTEGER` in `applyStamp()` and `applyErase()`.
   - Hardened `importSnapshot()` to reject `>= Number.MAX_SAFE_INTEGER` in `snap.nextSeq`, `item.seq`, and `op.seq`, reject non-finite/non-positive `halfWidthM` when explicitly passed, and verify `safeNormPos()` on imported markings and ops.
   - Rejected overlong `explicitId` (`> 64` chars) in `applyStamp()` and validated `safeNormPos()` before allocating sequence numbers.
   - Hardened `replayMarkingOps()` to return an empty log on invalid `circumferenceM`, filter `null`/`undefined`/malformed ops *before* sorting, tie-break deterministically by `(seq, id, kind)`, and skip malformed stamp ops instead of throwing.
   - Added `isFinitePos(f.pos)` guard on `ctx.featureSource.featuresNear()` results in `validateMarkingPlacement()`.
2. **`packages/sim/src/markings/state.ts`**
   - Added `clearMarkingsRuntime()` and called it from `stepMarkings()` (when `!markingsEnabled(world) || !world.ring`) and `getWorldMarkingLog()` (when `!world.ring`) so detaching/re-attaching the same `RingSpec` or toggling `?flags=world-markings` cannot leak stale markings, spawn anchors, or cooldown ticks while staying O(1) zero-allocation on dormant worlds.
3. **`packages/sim/src/markings/surface.ts`**
   - Guarded `sampleMarkingSurface()` against non-finite/non-positive `ctx.spec.circumferenceM` and `ctx.spec.widthM`, plus non-finite `rayHit.pos`/`rayHit.distM` and normalized `hitPos`.
4. **`packages/sim/src/markings/markings.test.ts`**
   - Added regression tests covering all paths above (`#1700`).

## Checks & measurements

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
- `@arcward/sim` `tsc --noEmit` & `biome check .` (`187` files, `0` issues): PASS.
- `@arcward/sim` Node `src/markings/markings.test.ts`: **1/1 file, 7/7 tests PASS** (`idle=0.020 us/tick` vs `5 us` budget; `active(256)=0.021 us/tick` vs `50 us` budget).
