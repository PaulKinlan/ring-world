# 2026-12-16: Modularize `packages/sim/src/worker.ts` (#7052)

- **Task / Issue:** `#7052` (Refs `#5374`)
- **Branch:** `antigravity/sim-worker-split-7052`
- **Base `origin/main`:** `8689e69f1` (branched from `37f58589c`, merged `origin/main@8689e69f1`)

## What changed

Split `packages/sim/src/worker.ts` (`1,062` LOC) into cohesive, strictly acyclic `<= 600` LOC submodules while preserving 100% of value/type exports, lazy dynamic import boundaries (`core/systems-lazy.ts`, `replay/index.ts`, `hull-walk/index.ts`, `sidekick-worker.ts`, `digging/worker-port-lazy.ts`), message protocol/transferables, and tick-loop hot paths:

- `packages/sim/src/worker-shared.ts` (`290` LOC): worker constants (`VIEW_MESSAGE_EVERY`, `CRAFT_TELEMETRY_EVERY`, `IN_TYPES`, `HULL_WALK_FLAG_NAME`, `SIDEKICK_FLAG_NAME`), handle/options/runtime types (`SimWorkerHandle`, `SimWorkerOptions`, `Running`), and zero-allocation view/telemetry/replay snapshot emitters (`writeRunViewSnapshot`, `sendRunView`, `resetRunReplayAnchor`, `emitRunReplaySnapshot`, `emitRunCraftTelemetry`, `maybeEmitRunCraftTelemetry`, `emitRunHullWalkState`, `safeRingKeyForDig`).
- `packages/sim/src/worker-actions.ts` (`348` LOC): `placePlayerOnRing`, `handleSetRingMessage`, `loadWorkerOptionalModules`, `applyDebugHopOnRun`, and `handleHullWalkMessage`.
- `packages/sim/src/worker.ts` (`563` LOC): `startSimWorker` lifecycle (`init`, `tickOnce`, `pump`, `applyClockMode`, scope listeners, channel routing, `stop`) and full pass-through re-exports matching the pre-split surface (`7/7` runtime exports).
- `packages/sim/src/worker-split.test.ts` (`76` LOC): locks exact export parity against `core/public.ts`, `<= 600` LOC ceiling per worker module, and strictly acyclic relative import DAG.
- `tools/check/src/ratchets/god-files-allowlist.json`: removed `"packages/sim/src/worker.ts": 1062` (`-1,062` cap LOC).

## Checks & measurements

- `pnpm --filter @arcward/sim exec vitest run src/worker.test.ts src/worker-split.test.ts src/core/systems-lazy.test.ts src/sidekick/worker-wiring.test.ts`: `4/4` test files (`39/39` tests) passed in `5.43s`.
- Stage-1 (`62b7e3887`, `origin/main@37f58589c`): `pnpm check passed on 62b7e3887 in 75 s` (`env -u CI pnpm check --strict --browser=none`, `repo checks` `24/24` in `4.5 s`, `Tasks: 14/14` in `70.2 s`, `@arcward/sim:test:node` `126 passed | 1 skipped (127)` / `962 passed | 1 skipped (963)`, `@arcward/tool-check:test:node` `33/33` / `242/242`, `@arcward/collector:test:node` `89/89` / `649/649`, `@arcward/web:test:node` `497/497` / `2,973/2,973`, `bundle-budget: passed`, `0` Chromium).
- Stage-2 (`da7c130da`, `origin/main@8689e69f1`): `pnpm check passed on da7c130da in 72 s` (`repo checks` `24/24` in `4.5 s`, `Tasks: 14/14` in `62.5 s`, `@arcward/sim:test:node` `127 passed | 1 skipped (128)` / `964 passed | 1 skipped (965)`, `@arcward/web:test:node` `498/498` / `2,975/2,975`, `bundle-budget: passed`, `@arcward/sim:test:browser` `1 passed (1)` / `3 passed (3)` in `4.5 s`).
