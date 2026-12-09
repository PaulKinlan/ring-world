# 2026-12-08 — Fix `sim/artifacts` & `audio/chimes` audit defects (`Closes #1014`)

Tool / model: `antigravity gemini-4-neon` (`testkit-fix` worker).

## What I did

Audited newly merged `#194` `packages/sim/src/artifacts/**` and `packages/audio/src/chimes/**`, filed `#1014`, and fixed all 5 classes of bugs with targeted regression tests:

1. **`packages/sim/src/artifacts/advect.ts`:**
   - Guarded `s0`, `sMid`, and `s1` against `undefined` returns from `water.waterAt(...)` (preventing `TypeError` on `s0.kind` / `s1.kind` / `s1.flowS`).
   - Replaced per-substep `{ flowSpeed, valid }` object allocations in `scaledVelocity` with scalar `-1` / `flowSpeed >= 0` returns (zero steady-state allocations per substep).
   - Bounded finite ring coordinates (`|ts0|, |s| <= 1e15`) and verified `isFinitePos(norm)` after `normalisePos` so extreme inputs never silently wrap or corrupt `bottle.pos`.
   - Guarded `bottle.lastSimS` and `bottle.traveledM` against non-finite starting values via `advanceLastSimS` and `addTraveledM`.
2. **`packages/sim/src/artifacts/log.ts`:**
   - Bounded `isFinitePos` (`|ts0|, |s| <= 1e15`) and verified `isFinitePos(normPos)` after `normArtifactPos` in `validateCommonPlacement` (`'invalid-pos'` on extreme coordinates) and `importSnapshot`.
   - Rejected `snap.nextSeq >= Number.MAX_SAFE_INTEGER` and any bottle/chime/op `seq >= Number.MAX_SAFE_INTEGER` in `importSnapshot` so `#nextSeq = maxSeq + 1` never escapes safe integer precision.
   - Validated all entries `0..snap.ops.length - 1` in `importSnapshot` (instead of skipping `0..opStart - 1`) while still retaining the latest `ARTIFACT_MAX_OP_HISTORY` ops, preventing corrupt prefix ops from bypassing validation.
   - Hardened `replayArtifactOps` (`RingArtifactLog.replay`): deterministic tie-breaker sort (`seq`, `id`, `kind`), full payload validation, `MAX_BOTTLES_PER_RING` / `MAX_CHIMES_PER_RING` capacity enforcement so exported snapshots always round-trip through `importSnapshot`, `#nextSeq` advancement on no-op `remove` ops, and zero live `obs.count` / `obs.event` telemetry pollution during offline replay.
3. **`packages/audio/src/chimes/start.ts`:**
   - Passed `teardown(node !== null)` in `ready.catch` so a throw in `workletNode.connect(output)` or flushing `pending` sends `{ type: 'stop' }` to the AudioWorkletProcessor instead of leaving a zombie audio thread processor.
   - Guarded `send()` (`port.postMessage`) and `setVolume()` (non-finite `ctx.currentTime` or closed-context `setTargetAtTime` throws).
4. **`packages/audio/src/chimes/shared.ts`:**
   - Enforced full `CHIME_SNAPSHOT_BYTES` (`64`) and 4-byte alignment in `chimeViews`.
   - Fixed signed int32 seqlock wraparound in `writeChimeParams` using a single atomic release (`prevEven === -2 ? 3 : 1`) so `-1 -> 2` never transiently exposes `seq === 0` to concurrent worklet readers.
5. **`packages/audio/src/chimes/voice.ts`:**
   - Clamped fundamental tube frequency `f` to `nyquistSafe = sr * 0.45` in `#configureModes` (matching overtone `fo`) and cleared `#y1/#y2/#oy1/#oy2` on mode/scale/material/seed switches.
   - Cleared stale `#y1/#y2/#oy1/#oy2` resonator state on `t.gain <= 0` so muted chimes never emit phantom bursts if `gain` later rises in calm air.
   - Applied `flushDenormal` to output samples `outL`/`outR` before writing `left[i]`/`right[i]`.

## Checks run

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `@arcward/sim` `typecheck` & `lint` (`95` files, `0` issues): PASS
- `@arcward/audio` `typecheck` & `lint` (`55` files, `0` issues): PASS
- `@arcward/sim` Node Vitest (`src/artifacts/artifacts.test.ts`): **1/1** file, **10/10** tests PASS (`idle=0.127 us/tick`, `active(32)=11.75 us/tick` vs `100 us` budget)
- `@arcward/audio` Node Vitest (`src/chimes/chimes.test.ts`): **1/1** file, **9/9** tests PASS (`ChimeVoice quantum(128)=10.54 us` vs `150 us` budget)
- `@arcward/audio` Chromium isolated (`src/chimes/start.browser.test.ts`): **1/1** file, **2/2** tests PASS (`2.49 s`)
