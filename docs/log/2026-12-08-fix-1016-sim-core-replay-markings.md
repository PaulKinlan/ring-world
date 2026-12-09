# 2026-12-08 — Fix `#1016`: harden `packages/sim/src/{core,replay,markings}/**` against overflow, NaN, and malformed inputs

- **Tool / Model:** `antigravity gemini-4-neon` (`@terrain-fix`)
- **Issue:** Closes #1016 (`bug(sim/core,replay,markings): guard extreme timestamp/interpolation overflow, Float32/residual poisoning, codec NaN payloads, and direct applyStamp/queryNearby edges`)
- **Branch:** `antigravity/fix-1016-sim-core-replay-markings`

## Audit & Changes

Audited `packages/sim/src/{core,replay,markings}/**` (100% disjoint from open PRs and `survey/` / `artifacts/`) for determinism, NaN/overflow, ring-wrap, and lifecycle bugs:

1. [`packages/sim/src/core/loop.ts`](../../packages/sim/src/core/loop.ts):
   - Guarded `constructor(tickHz)` against subnormal `tickHz` (`1e-308`) where `1000 / tickHz` overflows to `Infinity`.
   - Guarded `advance()` against `±1e308` timestamp jumps (`elapsed` / `#accMs` / `rawTicks` / `dropped` overflow) so `#accMs`, `alpha`, and `msUntilNext()` never poison to `NaN`.
2. [`packages/sim/src/core/path.ts`](../../packages/sim/src/core/path.ts):
   - Used non-overflowing comparator in `startPath` and scaled ratio fallback for opposing `±1e308` `atS` spans.
   - Switched `u`, `h`, and `pitch` interpolation to endpoint-exact `a * (1 - f) + b * f`, wrapped `lerpAngle` inputs before subtraction, and wrapped `a.pos` before adding `ds`.
3. [`packages/sim/src/core/pos.ts`](../../packages/sim/src/core/pos.ts) & [`packages/sim/src/core/sim.ts`](../../packages/sim/src/core/sim.ts):
   - Guarded `wrapPos` when `circumferenceM / TILE_BASE_M` underflows to `0` (`Number.MIN_VALUE`) and reduced extreme `ts0`/`s` modulo `tilesAround`/`circumferenceM` before `normalisePos`.
   - Clamped non-finite and negative `dtS` to `0` in `stepWorld` before invoking `stepPath` and systems.
4. [`packages/sim/src/replay/{ring-buffer,codec,replayer}.ts`](../../packages/sim/src/replay/ring-buffer.ts):
   - Guarded `clampI16(NaN)` and reset look/wheel quantization residuals on `Int16` saturation / overflow so `±1e308` spikes never poison `#resLookX`/`#resLookY`/`#resWheel`.
   - Required `Number.isFinite(Math.fround(...))` before writing `dtS`/`flySpeed` to `Float32Array`, and added finite guards to `copyWorldToMutableAnchor` and `captureCrashReplayAnchor`.
   - Hardened `decodeCrashReplay` (`readRingSpec`, `readAnchor`, `decodeTickStream`, `varUint` 5th-byte upper bits, `artKind` tag) to reject `NaN`/`Infinity` and non-positive ring dimensions, and clamped `moveX`/`moveY` in `encodeTickStream` to `[-128, 127]` so `prevMoveX`/`prevMoveY` never desyncs with `i8`.
   - Guarded `replayCrashTrace` against non-finite `anchor.worldTick` and non-finite tick deltas.
5. [`packages/sim/src/markings/log.ts`](../../packages/sim/src/markings/log.ts):
   - Validated `stampId`, `pigment`, finite `pos`, and positive finite `circumferenceM` in direct `applyStamp()`, and defaulted non-finite `radiusM` to `MARKING_DEFAULT_RADIUS_M`.
   - Fixed `queryNearby` to return `[]` when `maxCount` is `NaN` (`!(maxCount > 0)`).
   - Hardened `validateMarkingPlacement` cooldown check against `NaN` `tick`/`lastPlaceTick` and used non-overflowing comparator in `replayMarkingOps`.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `@arcward/sim` `typecheck` & `lint` (`95` files, `0` issues): PASS
- `@arcward/sim` Node Vitest: **24/24** active files (1 skipped), **214/214** active tests PASS (`InputRingBuffer.record=0.221 us/tick`, `world-markings idle=0.060 us/tick`, `sim tick=1.02 us`)
