---
id: sim-crash-replay
title: "Deterministic 30-second quantized input-ring crash replays (#181)"
milestone: M2
wave: 12
package: packages/sim
owns:
  - packages/sim/src/replay/**
  - packages/sim/src/core/sim.ts
  - packages/sim/src/worker.ts
  - packages/sim/src/index.ts
  - packages/obs/src/hub.ts
  - packages/obs/src/unclean-exit/watch.ts
  - apps/web/src/flags/crash-replay.ts
depends_on: [core-contracts, sim-core, obs-client, obs-unclean-exit, collector]
critical_path: false
size: M
design: [03-procedural-generation.md, 05-architecture.md, 08-performance-and-observability.md, 32-telemetry-privacy.md]
---

## Goal

Record a zero-allocation 30-second (`1,800`-tick at `SIM_TICK_HZ = 60`) circular buffer of quantized `InputState` deltas plus anchor world state inside `@arcward/sim`, so any unhandled error, WebGPU device loss, or browser crash can export a compact (`<= 3.5 KB`) deterministic reproducer that replays the exact trajectory (`stepWorld`) in tests or local debugging. Until Paul answers `docs/questions/2026-12-08-crash-replay-telemetry.md` (currently `docs/design/32-telemetry-privacy.md` prohibits uploading input recordings / session replay telemetry), all runtime wiring stays behind `?flags=crash-replay` and restricts collector attachment to dev/preview opt-in or local manual export without mutating `32-telemetry-privacy.md` or collector schemas.

## Consumes

- From `@arcward/core`:
  - `InputState` (`buttons`, `timeMs`, `moveX`, `moveY`, `lookAccumX`, `lookAccumY`, `wheelAccum`, `jumpPresses`, `flyTogglePresses`, `surveyPresses` from `packages/core/src/layouts/input-snapshot.ts`), `INPUT_BUTTONS`, `RingPos`, `RingSpec`, `SIM_TICK_HZ` (`60`), `tickMetric`, `ObsRecord`, `OBS_MAX_BATCH_BYTES` (`65536`), `parseFlags`.
  - Additive `contract` prerequisite (`contract-crash-replay`, its own small PR touching only `packages/core/src/messages.ts`): `MainToSim` `M<'exportCrashReplay', { id: number }>` (or `requestCrashReplay`) and `SimToMain` `M<'crashReplay', { id: number; encoded: string; byteLength: number }>` so `apps/web` can request the latest ring snapshot without leaking sim internals.
- From `@arcward/sim` (`packages/sim/src/core/`):
  - `stepWorld`, `TICK_HZ`, `TICK_S`, `copyInput`, `LookConsumed`, `createWorld`, `World`, `setRing`, `setMode`, `teleport`.
- From `@arcward/obs`:
  - `startHub`, `Hub`, `obs` (`obs.error`, `obs.event`, `obs.hist`), `watchUncleanExit` (`MARKER_PREFIX`, `UncleanExitMarker` in `packages/obs/src/unclean-exit/watch.ts`).
- Collector budget constraint observed in `apps/collector/src/routes/obs.ts`: `MAX_DATA = 4096` bytes for any error/event `d` payload (`OBS_MAX_BATCH_BYTES = 65536` batch cap).

## Produces

### Pure deterministic ring buffer and codec (`packages/sim/src/replay/**`, exported via `packages/sim/src/index.ts`)

- `CRASH_REPLAY_FLAG = 'crash-replay'`
- `CRASH_REPLAY_FORMAT_VERSION = 1`
- `CRASH_REPLAY_TICKS = 1800` (`30 s * 60 Hz`)
- `CRASH_REPLAY_MAX_ENCODED_BYTES = 3584` (leaves headroom inside collector `MAX_DATA = 4096` when embedded in `d.replay`).
- `CrashReplayAnchor`:
  - `{ v: 1; spec: RingSpec; spawn: RingPos; look: [number, number]; timeS: number; mode: 'walk' | 'fly'; flySpeed: number; tick: number; worldTick: number; consumedX: number; consumedY: number }`
  - Captured whenever the ring wraps an anchor epoch, or on `setRing`, `teleport`, `setMode`, `setTimeScale`, or `debugHop` (so every 30-second window starts from a known exact initial world state without drift).
- `InputRingBuffer`: pre-allocated typed-array circular buffer (no per-tick object or array allocations):
  - Stores per-tick quantized deltas for `1,800` ticks: `buttons` (`Uint8Array` / `Uint16Array`), quantized `moveX` / `moveY` (`Int8Array` mapped linearly over `[-1, 1]`), quantized per-tick `dLookX` / `dLookY` & `dWheel` (`Int16Array` quantized sub-pixel / wheel increments with residual accumulator carry so cumulative drift stays bounded), plus delta `dJumpPresses`, `dFlyTogglePresses`, `dSurveyPresses` (`Uint8Array`) and `dtS` variance / non-default `setFlySpeed` or `setMode` markers.
  - `record(world: World, input: InputState, lookDx: number, lookDy: number, dWheel: number): void`
  - `reset(anchor: CrashReplayAnchor): void`
  - `snapshot(): CrashReplayTrace` (returns ordered `[anchor, ticks...]` from oldest valid anchor in window up to latest tick).
- `encodeCrashReplay(trace: CrashReplayTrace): string` and `decodeCrashReplay(encoded: string): CrashReplayTrace`:
  - Run-length compresses repeated idle/steady ticks and encodes to compact base64url binary; enforces strict `byteLength <= CRASH_REPLAY_MAX_ENCODED_BYTES` by trimming the oldest tail ticks cleanly when high-entropy inputs exceed `3,584` bytes (never failing or blowing up `MAX_DATA = 4096`).
- `replayCrashTrace(trace: CrashReplayTrace, systemsFactory: () => readonly System[]): CrashReplayResult`:
  - Deterministically re-initializes `World` from `trace.anchor` and steps `stepWorld` across every tick in `trace.ticks`, returning final `{ world, finalPos, finalLook, ticksReplayed }` for headless Node unit/repro verification.

### Runtime integration behind `?flags=crash-replay` (`sim/worker.ts`, `obs`, `apps/web/src/flags/crash-replay.ts`)

- In `packages/sim/src/worker.ts`: when `'crash-replay'` is present in `init.flags`, instantiate one `InputRingBuffer`, advance it inside each `TickLoop` step at `0` heap allocation (`<= 0.02 ms/tick` inside `sim.tick`), snapshot cleanly on `MainToSim` `'exportCrashReplay'`, and emit an immediate compact replay payload inside `crashReplay` when sim itself catches an unhandled worker error.
- In `packages/obs/src/unclean-exit/watch.ts` & `packages/obs/src/hub.ts`:
  - Only when explicitly enabled by `?flags=crash-replay` AND `docs/questions/2026-12-08-crash-replay-telemetry.md` permits upload for the current `ENV` (`dev`/`preview` by default, or `local-only` if chosen), attach sanitized `d.replay` (base64url binary, zero typed free-text/PII; stripped by `scrub` in prod unless Paul updates `32-telemetry-privacy.md`) on error / `unclean-exit` markers.
- In `apps/web/src/flags/crash-replay.ts`:
  - Activates only when `?flags=crash-replay` is set; adds a minimal keyboard/UI debug hook (`Copy crash replay` or unhandled error capture) and tests clean `?flags=crash-replay` loading on Cloudflare preview without touching eager boot bundles when the flag is off.

## Steps

1. **Additive contract PR (`packages/core`):** Open a standalone `contract` PR adding `MainToSim` `'exportCrashReplay'` and `SimToMain` `'crashReplay'` to `packages/core/src/messages.ts` + exhaustive `messages.test.ts` checks.
2. **PR 1/2 (`packages/sim`):** Tests first in `packages/sim/src/replay/replay.test.ts` verifying:
   - zero per-tick allocation behavior and wrap-around at `CRASH_REPLAY_TICKS = 1800` across `setRing`, `teleport`, `setMode`, and discontinuous inputs;
   - lossless `encodeCrashReplay` / `decodeCrashReplay` round-trip and worst-case random-input truncation staying strictly `<= CRASH_REPLAY_MAX_ENCODED_BYTES` (`3584 B`);
   - bit-identical deterministic `replayCrashTrace` agreement against a live `stepWorld` trajectory (including wrap across `ts0 = 0`, walk/fly transitions, jump/survey discrete presses, and `applyLook` residual accuracy within tolerance);
   - CPU cost benchmark inside Node unit test adhering to `AGENTS.md` Rule 9 (real budget `< 0.02 ms/tick` documented in comment, printed measured `us/tick`, 10× CI wall-clock guard).
   Implement `packages/sim/src/replay/**`, wire behind `flags` inside `packages/sim/src/worker.ts`, and verify with `pnpm test sim`.
3. **PR 2/2 (`packages/obs` + `apps/web`):** Following the decision in `docs/questions/2026-12-08-crash-replay-telemetry.md`, wire `watchUncleanExit` / error attachment behind `CRASH_REPLAY_FLAG` (`apps/web/src/flags/crash-replay.ts`), verify collector `MAX_DATA = 4096` acceptance in unit tests, and verify `?flags=crash-replay` on Cloudflare preview (`0` console/page errors; zero overhead/storage writes when the flag is off).

## Definition of done

- `pnpm check`, `node tools/check/src/cli.ts`, and `pnpm test sim obs` pass.
- `InputRingBuffer` allocates zero objects/arrays per tick, adds `< 0.02 ms/tick` overhead (`<= 1%` of the `2 ms` sim budget in `08-performance-and-observability.md`), and encodes `1,800` typical ticks in `<= 3.5 KB` (`<= CRASH_REPLAY_MAX_ENCODED_BYTES`), fitting inside `apps/collector`'s `MAX_DATA = 4096` error attachment limit.
- Deterministic `replayCrashTrace` test reproduces a 30-second walk + jump + look + `ts0`-crossing trajectory back to matching `ViewState` coordinates and mode.
- Privacy compliance matches `docs/questions/2026-12-08-crash-replay-telemetry.md` / `docs/design/32-telemetry-privacy.md` (strictly behind `?flags=crash-replay` with zero input trace recording or network upload when the flag is off or telemetry is opted out).
- Switched on and manually verified on the deployed Cloudflare preview URL behind `?flags=crash-replay`.

## Out of scope

- Transmitting WebGPU command-stream / shader state dumps or canvas screenshots (covered separately by `captureFrame` / `obs` WebGPU error scopes).
- Attaching input traces to production player telemetry by default before Paul updates `docs/design/32-telemetry-privacy.md` (`docs/questions/2026-12-08-crash-replay-telemetry.md`).
- Collector D1 schema changes or new UI replay playback viewer (traces replay in `packages/sim` / CLI Node harnesses first).
