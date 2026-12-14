# 2026-12-14 — Collector: measure and reduce `/_/w/:ringKey/ops` commit latency (#5999)

**Owner:** `[antigravity gemini-flash-next (render-trees)]`
**Issue:** #5999 (`found`, `size-M`)
**Design / Reference:** [docs/design/22-multiplayer.md](../design/22-multiplayer.md) · [apps/collector/AGENTS.md](../../apps/collector/AGENTS.md)

## Root Cause

`handleOpsPost` in [apps/collector/src/routes/world.ts](../../apps/collector/src/routes/world.ts) previously executed **4 serial D1 round trips** for every fresh human create op (`marking` stamp, `cairn` / `echo-stone` place, `craft-ghost` publish) and **5 serial D1 round trips** for every fresh agent create op (`3` for non-create ops), serialized around the Workers Rate Limiting RPC:

1. `SELECT ... FROM world_ops WHERE ring_key = ? AND client_op_id = ?` (unconditional pre-check returning 0 rows on every new write)
2. `checkDualRateLimit(...)` (`RL_WORLD_WRITE_ID` + `RL_WORLD_WRITE_IP` bindings)
3. `countActiveEntitiesInRegion(..., false)` (total active entity count in region)
4. *(agent create only)* `countActiveEntitiesInRegion(..., true)` (second pass over the same `(ring_key, rs, ru, kind)` rows)
5. `INSERT OR IGNORE INTO world_ops ... SELECT ... WHERE ? = COALESCE(...)`
6. `SELECT ... FROM world_ops WHERE ring_key = ? AND client_op_id = ?` (re-read solely to obtain `seq` / inspect failure)

In Cloudflare Worker Previews where edge Worker colos communicate with a single-region D1 database (`arcward_obs_preview`), stacking `4`–`5` serial D1 RPC round trips accounts directly for the `498–582 ms` commit-to-`201` latency observed on `#5999` (while `RegionShardDO` push took `14–34 ms`).

## Changes

- [apps/collector/src/routes/world-ops-db.ts](../../apps/collector/src/routes/world-ops-db.ts) & [apps/collector/src/routes/world.ts](../../apps/collector/src/routes/world.ts):
  - **Single-round-trip atomic conditional `INSERT ... RETURNING`:** Collapsed idempotency pre-check (`client_op_id`), ownership validation (`COALESCE` on latest visible create op), single-pass total + agent region density caps (`COUNT(DISTINCT ...)`), and inserted row return (`RETURNING seq, ...`) into one atomic SQLite/D1 statement (`insertWorldOpReturning`). Fresh human create, agent create, and non-create ops all commit in **`1` D1 round trip** (down from `4`, `5`, and `3` respectively).
  - **Combined fallback diagnostics:** When `insertWorldOpReturning` returns no row (cross-isolate retry, conflict, region cap reached, or ownership error), `diagnoseUninsertedWorldOp` resolves `existing` (`LEFT JOIN`) + both active counts in **`1` combined read** instead of `3` serial reads.
  - **Per-DB bounded isolate LRU (`recentCommittedByDb`, max `512`):** Because `world_ops` content columns are immutable once written (`rollbackAuthorOps` only sets `hidden = 1`), same-isolate duplicate retries and `clientOpId` conflicts resolve in **`0` D1 round trips** without consuming burst rate-limit tokens (even after `agentLimiter` burst `4` is exhausted).
  - **Strict no-D1 rate-limit rejection:** `checkDualRateLimit` executes before D1 writes, so saturated memory limiters and `RL_WORLD_WRITE_{ID,IP}` binding rejections return `429` with **`0` D1 calls**.
  - **Phase Timing Instrumentation:** Added `Server-Timing` (`auth`, `parse`, `rl`, `db` with `desc="trips=<n>"`, `notify`, `total`) on `POST /_/w/:ringKey/ops`, optional `WorldHandlerOptions.onTiming`, and structured slow-commit logging (`world-ops-slow` outside `dev` when `totalMs >= 250`).
- [apps/collector/src/routes/world-ops-perf.test.ts](../../apps/collector/src/routes/world-ops-perf.test.ts): Added unit regression tests asserting `dbRoundTrips === 1` (human/agent create, non-create), `0` D1 trips on same-isolate retry & rate-limit reject, retry success at `0` RL tokens, cross-isolate fallback semantics (`200`, `403`, `409`), and `Server-Timing` formatting.
- [apps/collector/src/lib/region-notify.worker.test.ts](../../apps/collector/src/lib/region-notify.worker.test.ts): Added live `workerd` regression test running 5 sequential signed marking stamps + `readOnly=1` listener WebSocket verification (`trips=1` on fresh stamps, `trips=0` on replay).

## Measurements

### Local `workerd` (`startTestWorker()` 5x sequential human marking stamps)

| Metric | Before | After | Delta |
| --- | --- | --- | --- |
| D1 round trips (human create) | `4` | `1` | `-75%` (`-3` RTTs) |
| D1 round trips (agent create) | `5` | `1` | `-80%` (`-4` RTTs) |
| D1 round trips (non-create) | `3` | `1` | `-67%` (`-2` RTTs) |
| D1 round trips (same-isolate retry) | `1` | `0` | `-100%` |
| D1 round trips (`429` RL binding deny) | `1` | `0` | `-100%` |
| Local `workerd` 5x `201` client wall (`ms`) | `14.01, 6.26, 7.60, 5.53, 6.12` | `10.01, 5.94, 5.18, 5.43, 4.72` | Worker `Server-Timing total`: `3.00, 2.00, 2.00, 2.00, 2.00 ms` (`trips=1`) |
| Replay retry in `workerd` (`200`) | — | `1.00 ms` (`trips=0`) | — |

### Node `node:sqlite` + Simulated `110 ms` D1 RTT (modeling preview cross-region D1)

| Actor | Before (`5x` stamps, `ms`) | After (`5x` stamps, `ms`) | Delta |
| --- | --- | --- | --- |
| Human create (`4 -> 1` D1 trips) | `447.45, 453.90, 450.21, 450.53, 452.27` | `112.21, 112.69, 111.84, 112.69, 112.83` | `~-75%` (`~-338 ms/op`) |
| Agent create (`5 -> 1` D1 trips) | `562.52, 568.45, 563.45, 557.41, 558.26` | `111.36, 110.74, 112.76, 123.86, 129.39` | `~-79%` (`~-445 ms/op`) |

## Checks

- Full off-GPU strict workspace check (`pnpm check --strict --browser=none`, `0` Chromium): recorded on PR.
