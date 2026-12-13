# 2026-12-13: Feat #5808 — Wire SidekickDO Shared-World Alarms, RegionShardDO `/internal/agent-edit`, and `smooth` / `targetHM`

- **Issue:** [#5808](https://github.com/PaulKinlan/ring-world/issues/5808) (`found`, `size-S`, `#4880` follow-up)
- **Author:** `[antigravity gemini-flash-next]`
- **Branch:** `antigravity/feat-5808-collector-sidekick-shared-wiring`
- **Owns:**
  - `apps/collector/src/shared-edits/validate.ts`
  - `apps/collector/src/presence-do/region-shard-do.ts`
  - `apps/collector/src/sidekick-do/sidekick-do.ts`
  - `apps/collector/src/shared-edits/shared-edits.test.ts`
  - `apps/collector/src/presence-do/agent-bridge.test.ts`
  - `apps/collector/src/sidekick-do/sidekick-do.test.ts`
  - `apps/collector/src/sidekick-do/sidekick-do.worker.test.ts`
  - `docs/log/2026-12-13-feat-5808-collector-sidekick-shared-wiring.md`

## Changes Made

1. **`apps/collector/src/shared-edits/validate.ts` (`407` LOC `<= 600`)**
   - Updated `checkSharedEditOpInput` to accept `'smooth'` dig inputs and canonicalize them to `'flatten'` with default `targetHM = pos.h` when unset (preserving `DIG_EDIT_ACTIONS = ['carve', 'fill', 'flatten']` so the D1 `shared_edit_ops` `CHECK` constraint and `mcp.test.ts` frozen `tools/list` SHA-256 `050f355c...` stay intact).
   - Added optional `readonly targetHM?: number` on `ValidatedDigPayload`; validates finite numbers within `[-1e7, 1e7]` rounded to `1e-3`, while omitting the key when unset on non-smooth ops so existing payloads remain unchanged.
2. **`apps/collector/src/presence-do/region-shard-do.ts` (`1,029` LOC `<= 1,035` god-file ratchet)**
   - Extended `RegionShardDoOptions` with optional `env`, `sharedEditDb`, `protectedZones`, `burstLimiter`, `hourlyLimiter`, and `compactionThreshold`; extracts `WORLD_DB ?? OBS_DB` from `(state, env)` worker construction as well as options-based test harnesses.
   - Wired `POST /internal/agent-edit` (`INTERNAL_AGENT_EDIT_PATH`) via `createSidekickSharedShardEndpoint` (`apps/collector/src/sidekick-do/shared/public.ts`), sharing `this.#state` so accepted shared edits persist to D1 `shared_edit_ops` and broadcast `shared_edit_accepted` WebSocket frames strictly filtered by `hideAgents`. Returns `405` (`Allow: POST`) on non-POST and `503` when no shared-edit DB is bound. Extracted `#readInternalJson` helper for `#handleInternalAgentPose` / `#handleInternalAgentLeave` to stay below the `1,035` LOC ratchet.
3. **`apps/collector/src/sidekick-do/sidekick-do.ts` (`585` LOC `<= 600`)**
   - Added `resolveShard` on `SidekickDoOptions` defaulting to `env.REGION_SHARD_DO.get(idFromName(shardId))`, plus persisted `STORAGE_KEY_SHARED_RING` companion metadata (`#sharedRingKey`).
   - Updated `#handleHandoff` to accept `'private'` or `'shared'` scopes: `'shared'` strictly requires `REGION_SHARD_DO`/`resolveShard` and non-empty `ringKey` (`403 shared_world_disabled` otherwise, preserving `#4880` fail-closed guards), and validates `ringKey` via `parseRingKey` (`400 invalid_ring_key` on malformed strings).
   - Wired `alarm()` shared-world dispatch through `submitSidekickSharedJobOps` when `worldScope === 'shared'` and `opsAdded.length > 0`, recording only authoritatively submitted ops (`res.submittedOps`), stopping with `'blocked'`/`'revoked'` on refusal, and re-checking lease state after the async shard RPC so a concurrent `/take-back` cannot be overwritten back to `'server'`.
4. **Tests**
   - `apps/collector/src/shared-edits/shared-edits.test.ts`: verifies `DIG_EDIT_ACTIONS` contains `'smooth'`, valid/omitted/invalid `targetHM` handling (`6/6`).
   - `apps/collector/src/presence-do/agent-bridge.test.ts`: verifies `RegionShardDO` `/internal/agent-edit` method/DB guards, private-scope refusal, D1 persistence, idempotent `200` duplicate suppression, and `hideAgents` WebSocket broadcast filtering (`11/11`).
   - `apps/collector/src/sidekick-do/sidekick-do.test.ts`: verifies shared-world handoff (`flatten` + `smooth`), DO restart ringKey persistence, real SQLite `RegionShardDO` dispatch + `hideAgents` broadcast filtering, `35 m` spawn-zone `stopReason: 'blocked'`, and concurrent `/take-back` lease safety (`8/8`).
   - `apps/collector/src/sidekick-do/sidekick-do.worker.test.ts`: verifies live Miniflare `SidekickDO` -> `REGION_SHARD_DO` `/w/` alarms, persisted chunk ops, WebSocket `hideAgents` filtering, and protected-zone stop (`2/2`).

## Measurements & Verification Observed

- `pnpm biome check --write apps/collector/src/shared-edits apps/collector/src/presence-do apps/collector/src/sidekick-do`: clean (`32` files).
- `pnpm --filter @arcward/collector typecheck`: passed cleanly.
- `pnpm --filter @arcward/collector exec vitest run src/shared-edits/shared-edits.test.ts src/presence-do/agent-bridge.test.ts src/sidekick-do/sidekick-do.test.ts src/sidekick-do/sidekick-do.worker.test.ts src/sidekick-do/shared/shared-edits-bridge.worker.test.ts`: **`5/5` files, `28/28` tests passed in `9.71 s`**.
- Note: Filed follow-up issue [#5823](https://github.com/PaulKinlan/ring-world/issues/5823) noting `migrations/2026-12-09-shared-edits.sql`, `shared-edits/store.ts`, `sidekick-do/shared/dev-harness.ts`, and `apps/web/src/shared-edits/types.ts` still limit persisted D1 `shared_edit_ops.action` to `('carve', 'fill', 'flatten', 'place', 'remove')`; `SidekickDO` continues mapping `'smooth'` -> `'flatten'` + `targetHM` via `adapter.ts`.
- Full workspace off-GPU `pnpm check --strict --browser=none` receipt recorded in PR comments once executed on committed HEAD.
