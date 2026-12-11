# Session Log: `collector-ring-repairs` (`#4937`)

- **Date:** 2026-12-11
- **Agent:** `worldgen-terrain` (`[antigravity auto]`)
- **Task:** [`docs/tasks/collector-ring-repairs.md`](../tasks/collector-ring-repairs.md) (`#4937`, Idea G5 — *Repairs you can see from anywhere*, design `55-repairs-you-can-see-from-anywhere.md`, `?flags=ring-repairs`)
- **Status:** Draft PR pending upstream dependency `#4936` (`sim-ring-repairs`, `PR #5150`) merge.

## What was built

### 1. D1 Migration (`apps/collector/migrations/2026-12-11-ring_repairs.sql`)
- `ring_repair_faults` (`PRIMARY KEY (ring_key, fault_id)`): tracks permanent repair progress (`work_needed`, `work_done`, `completed`, `completed_at`, `completion_seq`, `updated_at`) per ring and fault.
- `ring_repair_work_log`: rolling per-identity hourly work-cap ledger indexed by `(identity_hash, created_at)` storing only per-ring salted SHA-256 hashes (zero raw player IDs, zero contributor rankings/rewards).
- `ring_repair_notices` (`seq INTEGER PRIMARY KEY AUTOINCREMENT`, `UNIQUE (ring_key, fault_id)`): monotonic per-ring completion notice log guaranteeing at most one completion notice per fault.

### 2. HTTP Endpoints (`apps/collector/src/ring-repairs/`)
- `GET / HEAD /r/:ring/repairs[?sinceSeq=N]`: resolves the ring via `@arcward/address` + `@arcward/ringspec` + `ringFaults(ringContext(spec))` (LRU-cached catalog in `ring.ts`) and returns `{ version: 1, ring, repaired, faults, latestSeq, notices }` with `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`.
- `GET /r/:ring/repairs/events[?sinceSeq=N | Last-Event-ID]`: Server-Sent Events (`text/event-stream`) stream delivering an immediate `snapshot` frame, any missed `repairComplete` notices strictly after `sinceSeq`, and live `repairComplete` push frames to all connected subscribers on that ring (`notices.ts`), with clean abort/cancel teardown. Subscribes to live notices *before* the D1 snapshot read (Part-1 review note `#12578`), buffering anything published during the read round-trip and de-duplicating by exact `seq` against the snapshot, so a completion landing mid-handshake is never lost or sent twice.
- `POST /r/:ring/repairs/:fault/work`:
  1. Verifies the ring and fault id exist on that ring (`400 unknown_fault` for forged or unknown fault ids before touching D1).
  2. Enforces `application/json`, `512`-byte body cap, and closed schema `{ amount: integer 1..24 }` (`400 unexpected_field` / `invalid_amount`, `413`, `415`).
  3. Verifies server-issued HMAC-SHA256 `arcward_id` cookie via `resolveServerIdentity` (`401 invalid_identity` on tamper, `503 identity_unconfigured` outside dev when secret unset; never sets cookies on `429`).
  4. Enforces Threat Model 40 Rule S2 dual per-identity + per-IP rate limiting (`checkDualRateLimit` with `RL_WORLD_WRITE_ID` / `RL_WORLD_WRITE_IP` + isolate-scoped `HourlyQuotaLimiter`) before any D1 write.
  5. Enforces rolling 1-hour per-identity work cap (`MAX_WORK_PER_IDENTITY_PER_HOUR = 60` across all faults on the ring; `429 work_cap_exceeded` + `Retry-After`).
  6. Executes a single atomic `UPDATE ring_repair_faults SET work_done = MIN(work_needed, work_done + ?1), completed = CASE WHEN work_done + ?1 >= work_needed THEN 1 ELSE 0 END, completed_at = CASE WHEN work_done + ?1 >= work_needed THEN COALESCE(completed_at, ?2) ELSE completed_at END, updated_at = ?2 WHERE ring_key = ?3 AND fault_id = ?4 AND completed = 0 RETURNING work_done, completed, completed_at` followed by `INSERT OR IGNORE INTO ring_repair_notices` (`UNIQUE (ring_key, fault_id)`). Under simultaneous completion races, strictly ONE caller wins completion (`201`, `justCompleted: true`), the concurrent loser receives `409 already_repaired` without burning its hourly cap, and strictly ONE completion notice is persisted and broadcast to all connected SSE clients.

### 3. Router & S2 Rate-Limit Coverage
- `apps/collector/src/router.ts`: added minimal lazy hook (`isRingRepairsPath(pathname)` -> `await import('./ring-repairs/route.ts')`) immediately before the `/r/*` SPA fallback so normal `/r/:ring` and `/r/:ring/:sector` world links stay intact and never import `@arcward/worldgen`.
- `apps/collector/src/lib/rate-limit-coverage.test.ts`: registered `2026-12-11-ring_repairs.sql` and section 11 verifying dual per-identity + per-IP rate limiting (`RL_WORLD_WRITE_{ID,IP}` + fallback) on `POST /r/:ring/repairs/:fault/work`.

## Verification

- `pnpm --filter @arcward/collector lint` — passed (`133` files, `0` errors / `0` warnings).
- `pnpm --filter @arcward/collector typecheck` — passed (`0` errors).
- `pnpm --filter @arcward/collector exec vitest run src/ring-repairs/ring-repairs.test.ts src/ring-repairs/ring-repairs.worker.test.ts src/lib/rate-limit-coverage.test.ts` — `3/3` test files, `9/9` tests passed:
  - Forged/unknown fault ids and extra/free-text fields refused (`400`)
  - Tampered HMAC cookie (`401`) and unconfigured prod secret (`503`) fail closed
  - Rolling 1-hour per-identity work cap holds (`429` + `Retry-After`) while other identities contribute, and resets after 1 hour
  - Two simultaneous completion requests record strictly `1` completion, `1` notice row, `1` work-log row (loser gets `409 already_repaired`), and both live SSE clients receive `repairComplete` + clean teardown on abort
  - A completion published while the SSE handshake is still reading D1 is delivered to that client (no lost notice)
  - Live `workerd` + D1 E2E (`ring-repairs.worker.test.ts`): SPA `/r/amber-hollow` preserved, forged fault `400`, multi-player work sums to completion, subsequent post `409`, and two independent clients observe completion + SSE notice
- Full `pnpm check --browser=none` (`@arcward/collector` has no browser tests): passed in `33 s` (`19/19` repo checks, `@arcward/collector` lint + typecheck + `48/48` test files / `344/344` tests + `collector dry-run build passed in 5.0 s`).
