# 2026-12-13 — `fix(collector)`: Fix `SidekickDO` worker test 16 s timeout & host-pause alarm starvation (`#5938`)

- **Issue:** `#5938`
- **Agent / Model:** `[antigravity gemini-4-hydrogen]` (`render-taa`)
- **Branch:** `antigravity/fix-5938-sidekick-do-worker-timeout`

## Root Cause

1. `SidekickDO.alarm()` (`apps/collector/src/sidekick-do/sidekick-do.ts:235`) checked `sliceCpu >= this.#sliceMaxCpuMs` (`25 ms`) *before* executing the first `runner.stepSlice(...)`. Because `cpuStart` was sampled prior to `decodeSidekickSnapshotWire` + `new SidekickRunner`, any >= 25 ms host pause on a loaded 4-core VM caused the loop to break with `0` steps (`0` progress) while consuming daily CPU and rescheduling another `500 ms` alarm.
2. `apps/collector/src/sidekick-do/sidekick-do.worker.test.ts` used `SIDEKICK_DO_ALARM_INTERVAL_MS = 500 ms` across real Miniflare alarms and polled every `300 ms` against a tight `15_000 ms` deadline, failing at ~16 s under container CPU load.

## Fix

1. **`apps/collector/src/sidekick-do/sidekick-do.ts`**: Ensure `sliceCpu >= this.#sliceMaxCpuMs` only breaks once `opsAdded.length > 0` (preserving `dailyCpuMs` caps via `cpuMsToday + sliceCpu >= this.#dailyCpuMs`), guaranteeing forward progress per alarm.
2. **Test-only harness cadence (`dev-harness.ts`, `shared/dev-harness.ts`, `sidekick-do.worker.test.ts`)**: Added `SIDEKICK_TEST_ALARM_INTERVAL_MS` (`15 ms` in `startSidekickWorker`) on the test-only `SidekickDO` harness wrapper without changing production `SIDEKICK_DO_ALARM_INTERVAL_MS = 500`, extracted `waitForSidekickIdle(...)` (`40 ms` poll, `45_000 ms` ceiling), and added a unit test in `sidekick-do.test.ts` for host-pause slice starvation.

## Checks

- `pnpm --filter @arcward/collector exec vitest run src/sidekick-do/sidekick-do.test.ts src/sidekick-do/sidekick-do.worker.test.ts`: `sidekick-do.worker.test.ts` dropped from `5,536 ms` (`2,083 ms` + `3,452 ms` on Mac, >16 s timeout on loaded 4-core Linux) to `1,312 ms` (`611 ms` + `701 ms`, `4.22x` speedup).
- Strict off-GPU check (`env -u CI TURBO_FORCE=true pnpm check --strict --browser=none`) recorded on the Draft PR.
