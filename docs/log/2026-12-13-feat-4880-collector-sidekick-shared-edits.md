# 2026-12-13 — `collector-sidekick-shared-edits` (#4880)

- **Tool / Model:** `[antigravity gemini-flash-next]`
- **Branch:** `antigravity/feat-4880-collector-sidekick-shared-edits`
- **Issue:** `#4880` (`docs/tasks/collector-sidekick-shared-edits.md`)
- **PR:** `#5809` (`Closes #4880`)
- **Follow-up `found` issues:**
  - `#5808` (wire `SidekickDO` `worldScope: 'shared'` hook in `sidekick-do.ts`, `RegionShardDO` `/internal/agent-edit` handler in `region-shard-do.ts`, and `targetHM`/`smooth` in `shared-edits/validate.ts`)
  - `#5813` (`GET /_/sidekick/:id/status` shares `writeOwnerLimiter(20, 0.5)` and can flake `429` in `sidekick-do.worker.test.ts` under concurrent load)
- **Design:** `docs/design/39-ai-sidekicks.md` (§7 & §9), `docs/design/37-mcp-webmcp-and-shared-worlds.md` (§4)

## Completed & Verified

1. **Contracts & Adapter (`apps/collector/src/sidekick-do/shared/{types.ts,adapter.ts,public.ts}`):**
   - Enforces verified `#4859` server owner identity, active `server` lease (`holder === 'server'` and matching `leaseVersion`), `/w/`-only `worldScope === 'shared'` guard (`403 private_world_forbidden` on `/r/`), canonical 3-segment `agent:<ownerId>:<slot>` authorship (`deriveSidekickAgentAuthorId`), deterministic bounded `clientOpId` (`buildSidekickSharedEditClientOpId`), clamped `0.2..3.0 m` brush radius, and wrap-safe Level-5 `(rs, ru)` + 32 m chunk derivation across the `s = 0 / C` seam (`targetHM` preserved cleanly in `sidekickMeta`).
2. **Authoritative Shard Bridge (`apps/collector/src/sidekick-do/shared/bridge.ts`):**
   - Enforces `35 m` spawn/landmark protected zones (`checkProtectedZones`), Design 37 §4 agent burst rate bucket (`4 burst + 0.1/s` checked after D1 `(ring_key, client_op_id)` idempotency peek so retries never burn burst quota), and `128 ops/hr` agent hourly quota (`HourlyEditRateLimiter`) via `submitSharedEditOp` + `compactChunkSnapshot` (`> 256` chunk ops).
   - Emits durable accepted sequence notifications (`shared_edit_accepted`) **exactly once** per accepted edit (suppressed on idempotent retry `duplicate: true` and strictly omitted for `hideAgents: true` shard viewers).
   - `submitSidekickSharedJobOps` halts the server job immediately with explicit `stopReason` and human-readable `reason` on the first refusal (`protected_zone`, `rate_limited`, `forbidden_owner`, `stale_lease`, `private_world_forbidden`).
   - `rollbackSidekickAuthorEdits` stays strictly admin/moderator-only (`403` when `!isAdmin`) via `rollbackSharedEditsByAuthor`.
3. **Tests & E2E Evidence (`shared-edits-bridge.test.ts`, `shared-edits-bridge.worker.test.ts`, `dev-harness.ts`):**
   - Real Miniflare/`workerd` DO integration test with SQLite storage and two connected WebSocket clients (`hideAgents=0` vs `hideAgents=1`) verified seam-wrapping shared edit delivery (sequence `1` delivered once across idempotent retry, `0` broadcasts or chunk ops leaked to `hideAgents=1`), `protected_zone` halt at `s = 4 m`, `4`-burst `rate_limited` halt on op #5, and moderator `rollbackSharedEditsByAuthor` hiding all agent ops.
   - Measured 4-op shared-edit slice dispatch cost (`@arcward/perfkit` `measureBudget`): best **`0.49 ms`**, normalised **`0.46 ms`** (factor `1.17`, well inside `25 ms` DO slice cap).
   - `@arcward/collector` `src/sidekick-do/shared`: `2/2` files, `5/5` tests passed (`3.58s`); `lint` (`195` files) and `typecheck` clean.
