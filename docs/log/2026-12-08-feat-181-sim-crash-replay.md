# 2026-12-08 · feat(sim): deterministic 30-second quantized input-ring crash replays (`Refs #181`, PR 1/2)

- **Tool / model:** Antigravity (Gemini 4 Neon)
- **Branch:** `antigravity/feat-181-sim-crash-replay`
- **Issue:** `Refs #181` (PR 1/2 per `docs/tasks/sim-crash-replay.md`: pure deterministic ring buffer, compact binary codec, and headless replayer inside `packages/sim/src/replay/**` + `packages/sim/src/index.ts`; zero `packages/core` edits).

## Changes

- `packages/sim/src/replay/types.ts`:
  - Exports `CRASH_REPLAY_FLAG = 'crash-replay'`, `CRASH_REPLAY_FORMAT_VERSION = 1`, `CRASH_REPLAY_TICKS = 1800`, `CRASH_REPLAY_MAX_ENCODED_BYTES = 3584`, `REPLAY_MOVE_QUANT = 120` (exact representation in `Int8 [-120, 120]` for keyboard `±1` and gamepad halves/quarters/tenths), `REPLAY_LOOK_QUANT = 16`, `REPLAY_WHEEL_QUANT = 16`, and all public interfaces (`CrashReplayAnchor`, `CrashReplayTick`, `CrashReplayTickMarkers`, `CrashReplayTrace`, `CrashReplayResult`, `ReplayCrashTraceOptions`, `SystemsFactory`).
- `packages/sim/src/replay/ring-buffer.ts`:
  - `captureCrashReplayAnchor(world, consumed, logicalTick?)`: captures an exact world + camera + clock + fly + `LookConsumed` + initial button mask snapshot.
  - `InputRingBuffer`: pre-allocated typed arrays (`Uint16Array`, `Int8Array`, `Int16Array`, `Uint8Array`, `Float32Array`) + pre-allocated 8-slot epoch checkpoint ring (updating in place every `floor(capacity / 6) = 300` ticks) with **zero per-tick heap allocations**, sub-pixel residual carry accumulators for `lookDx`/`lookDy`/`dWheel`, wrapping uint32 discrete press-counter deltas (`dJumpPresses`, `dFlyTogglePresses`, `dSurveyPresses`), non-finite input sanitization, `reset(anchor)`, and `snapshot()`.
- `packages/sim/src/replay/codec.ts`:
  - `encodeCrashReplay(trace)` & `decodeCrashReplay(encoded)`: pure browser/Node-compatible binary + RLE (up to 128 identical steady ticks per byte) + sparse-bitmask + zigzag varint + base64url codec supporting all 3 `RingSpec.light.kind` schemes (`squares`, `orbital`, `artificial`) and exact 64-bit `bigint` seeds.
  - Enforces strict `encoded.length <= CRASH_REPLAY_MAX_ENCODED_BYTES` (`3,584` chars, leaving headroom inside `apps/collector`'s `MAX_DATA = 4096`) via O(log N) prefix trimming under adversarial high-entropy random inputs while keeping the newest ticks leading into the crash.
  - Rejects empty, invalid base64url, truncated, bad-magic, unsupported-version, or trailing-byte payloads cleanly.
- `packages/sim/src/replay/replayer.ts`:
  - `replayCrashTrace(trace, systemsFactory, options?)`: restores `World` from `trace.anchor`, primes `world.input` from anchor baselines so tick 0 deltas are never swallowed, invokes optional `onWorldInit(world)`, and deterministically steps `stepWorld` across `trace.ticks`.
- `packages/sim/src/replay/index.ts` & `packages/sim/src/index.ts`: public exports.
- `packages/sim/src/replay/replay.test.ts`: 8 comprehensive unit tests covering constants, residual carry + non-finite sanitization, lossless round-trip across all 3 light schemes + markers, worst-case random 1,800-tick `<= 3,584 B` truncation, malformed payload rejection, full 30-second (`1,800`-tick) walk + sprint + jump + look + `ts0 = 0` seam wrap + fly toggle + wheel speed + 3D flight deterministic replay, `> 1,800`-tick wrap-around epoch anchor replay + discontinuity `reset()`, and CPU budget benchmark.

## Measurements

- **CPU overhead (`InputRingBuffer.record`):** **`0.136 µs/tick`** (`2.44 ms` for `18,000` ticks = 10 full 30-second windows) vs real budget `< 20 µs/tick` (`0.02 ms/tick`, `<= 1%` of the `2 ms` `sim.tick` budget) — **~147× faster than budget**.
- **Encoded payload size:**
  - Full 30-second (`1,800`-tick) walk + jump + look + fly + seam-crossing session: well under `3,584` B (`CRASH_REPLAY_MAX_ENCODED_BYTES`).
  - Adversarial 1,800-tick max-entropy pseudorandom trace: cleanly trimmed to strictly `<= 3,584` B, preserving the most recent ticks leading up to the crash.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/sim run typecheck`: PASS
- `pnpm --filter @arcward/sim run lint`: PASS (`71` files, `0` errors, `0` warnings)
- `pnpm --filter @arcward/sim exec vitest run --project node`: PASS (`20/20` active files, `162/162` tests, `1` pre-existing skipped)
