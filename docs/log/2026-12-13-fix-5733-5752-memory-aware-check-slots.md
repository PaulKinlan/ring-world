# 2026-12-13 — Fix #5733 & #5752: Memory-Aware Check Slots & Configurable Admission Diagnostics

## Issues

- Closes `#5733` (`check: Phase 2a admission times out behind two healthy >10 min builds`)
- Closes `#5752` (`Concurrent checks on 8 GiB Linux can exhaust swap and time out web field notes and start-view Node tests`)

## Root Causes

1. **`#5752` (8 GiB Linux swap exhaustion):** `resolveCheckSlots()` defaulted to `2` concurrent Phase 2a slots and `resolveCheckConcurrency()` defaulted to `>= 2` concurrent tasks regardless of host RAM, while `@arcward/testkit` defaulted Vitest Node forks to `3` workers (`ARCWARD_NODE_WORKERS` unset). Running two concurrent checks (or overlapping `tsc` + multi-worker Vitest) on an 8 GiB VM saturated 4 GiB swap and pushed normal `5–9 s` web Node tests over their `30 s` timeout.
2. **`#5733` (10 min timeout behind healthy builds):** `DEFAULT_CHECK_SLOT_WAIT_TIMEOUT_MS` was hard-coded to `10 min` (`600_000 ms`) with no environment override and no periodic queue diagnostics, so a third `pnpm check` silently waited 10 minutes behind two healthy builds at 10m40s/11m04s and exited with an opaque timeout error.

## Changes

1. **`tools/check/src/check-budget.ts`** (`<= 600` LOC, zero deps):
   - Memory-aware threshold `LOW_MEMORY_THRESHOLD_BYTES = 10 GiB` (`isLowMemoryHost()`).
   - `resolveCheckNodeWorkers()`: defaults `ARCWARD_NODE_WORKERS=1` on `<= 10 GiB` hosts unless the caller explicitly set `ARCWARD_NODE_WORKERS`; leaves `> 10 GiB` hosts untouched.
   - `resolveCheckWaitTimeoutMs()`: parses `ARCWARD_CHECK_WAIT_MS` (`[0, 7_200_000]` ms), defaulting to `25 min` (`1_500_000 ms`).
   - `formatActiveSlotHolders()` & `formatCheckSlotWaitStatus()`: compact single-line queue wait diagnostics reporting active slot indices, PIDs, elapsed durations, and override env var.
2. **`tools/check/src/check-slots.ts`** (`<= 600` LOC):
   - `resolveCheckSlots()` defaults to `1` on CI or `<= 10 GiB` hosts (still `2` on `> 10 GiB` workstations, overridable via `ARCWARD_CHECK_SLOTS`).
   - `resolveCheckConcurrency()` defaults to `1` on `<= 10 GiB` hosts to eliminate `tsc` + Vitest overlap (overridable via `ARCWARD_CHECK_CONCURRENCY`).
   - Raises `DEFAULT_CHECK_SLOT_MAX_LEASE_MS` from `15 min` to `30 min` so healthy long builds on slower VMs are not evicted while alive (dead PIDs still reclaim immediately).
   - Adds `onProgress` (`progressIntervalMs`, default `30 s`) and `inspectActiveSlots()` to `acquireCheckSlot()`, honors `ARCWARD_CHECK_WAIT_MS` when `waitTimeoutMs` is omitted, guards diagnostic callbacks with `try/catch`, and appends active slot holder summaries to timeout errors.
3. **`tools/check/src/run-check.ts`**:
   - Wires `resolveCheckNodeWorkers()` into `phaseEnv` (`ARCWARD_NODE_WORKERS`), logs a one-line notice on `<= 10 GiB` hosts, and wires `onProgress` to `formatCheckSlotWaitStatus()`.
4. **`tools/check/src/check-slots.test.ts` & `tools/check/AGENTS.md`**:
   - Added deterministic high-RAM (`16 GiB`) vs low-RAM (`8 GiB` / `10 GiB` boundary) unit tests, env override precedence tests, `ARCWARD_CHECK_WAIT_MS` parsing tests, and periodic `onProgress` + timeout-diagnostics tests.

## Verification

- Pure Node change (`CHANGED_BROWSER_NAMES=[]`, zero browser packages affected, zero Chromium launched).
- `env -u CI TURBO_FORCE=true pnpm check --strict`: recorded on PR comment.
