# 2026-12-16: Modularize `packages/sim/src/worker.ts` (#7052)

- **Task / Issue:** `#7052` (Refs `#5374`)
- **Branch:** `antigravity/sim-worker-split-7052`
- **Base `origin/main`:** `37f58589c`

## What changed

Split `packages/sim/src/worker.ts` (`1,062` LOC) into cohesive, strictly acyclic `<= 600` LOC submodules while preserving 100% of value/type exports, lazy dynamic import boundaries (`core/systems-lazy.ts`, `replay/index.ts`, `hull-walk/index.ts`, `sidekick-worker.ts`, `digging/worker-port-lazy.ts`), message protocol/transferables, and tick-loop hot paths:

- `packages/sim/src/worker-shared.ts` (`290` LOC): worker constants (`VIEW_MESSAGE_EVERY`, `CRAFT_TELEMETRY_EVERY`, `IN_TYPES`, `HULL_WALK_FLAG_NAME`, `SIDEKICK_FLAG_NAME`), handle/options/runtime types (`SimWorkerHandle`, `SimWorkerOptions`, `Running`), and zero-allocation view/telemetry/replay snapshot emitters (`writeRunViewSnapshot`, `sendRunView`, `resetRunReplayAnchor`, `emitRunReplaySnapshot`, `emitRunCraftTelemetry`, `maybeEmitRunCraftTelemetry`, `emitRunHullWalkState`, `safeRingKeyForDig`).
- `packages/sim/src/worker-actions.ts` (`348` LOC): `placePlayerOnRing`, `handleSetRingMessage`, `loadWorkerOptionalModules`, `applyDebugHopOnRun`, and `handleHullWalkMessage`.
- `packages/sim/src/worker.ts` (`563` LOC): `startSimWorker` lifecycle (`init`, `tickOnce`, `pump`, `applyClockMode`, scope listeners, channel routing, `stop`) and full pass-through re-exports matching the pre-split surface (`7/7` runtime exports).
- `packages/sim/src/worker-split.test.ts` (`76` LOC): locks exact export parity against `core/public.ts`, `<= 600` LOC ceiling per worker module, and strictly acyclic relative import DAG.
- `tools/check/src/ratchets/god-files-allowlist.json`: removed `"packages/sim/src/worker.ts": 1062` (`-1,062` cap LOC).

## Checks & measurements

- `pnpm --filter @arcward/sim exec vitest run src/worker.test.ts src/worker-split.test.ts src/core/systems-lazy.test.ts src/sidekick/worker-wiring.test.ts`: `4/4` test files (`39/39` tests) passed in `5.43s`.
- Stage-1: running `env -u CI pnpm check --strict --browser=none` (`0` Chromium).
