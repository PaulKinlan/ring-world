# 2026-12-13: Feat #5808 — Wire SidekickDO Shared-World Alarms, RegionShardDO `/internal/agent-edit`, and `smooth` / `targetHM`

- **Issue:** [#5808](https://github.com/PaulKinlan/ring-world/issues/5808) (`found`, `size-S`, `#4880` follow-up)
- **Author:** `[antigravity gemini-flash-next]`
- **Branch:** `antigravity/feat-5808-collector-sidekick-shared-wiring`
- **Owns:**
  - `apps/collector/src/sidekick-do/sidekick-do.ts`
  - `apps/collector/src/presence-do/region-shard-do.ts`
  - `apps/collector/src/shared-edits/validate.ts`
  - Unit & integration tests (`sidekick-do.test.ts`, `agent-bridge.test.ts` / `presence-do` tests, `shared-edits.test.ts`, `sidekick-do.worker.test.ts`)
  - `docs/log/2026-12-13-feat-5808-collector-sidekick-shared-wiring.md`

## Plan

1. Add `'smooth'` to `DIG_EDIT_ACTIONS` and optional validated `targetHM` to `ValidatedDigPayload` in `apps/collector/src/shared-edits/validate.ts`.
2. Wire `INTERNAL_AGENT_EDIT_PATH` (`/internal/agent-edit`) and `hideAgents`-aware `shared_edit_accepted` WebSocket broadcast into `RegionShardDO` (`apps/collector/src/presence-do/region-shard-do.ts`) via `createSidekickSharedShardEndpoint`.
3. Wire `worldScope: 'shared'` handoff validation (`REGION_SHARD_DO` / `resolveShard` + valid `ringKey`) and `alarm()` op dispatch through `submitSidekickSharedJobOps` (with stop-on-refusal and concurrent lease-revocation safety) in `apps/collector/src/sidekick-do/sidekick-do.ts`.
4. Cover validation, `RegionShardDO` endpoint + `hideAgents` filtering, `SidekickDO -> RegionShardDO` shared-world alarms + protected-zone/lease refusals, and private `/r/` fail-closed isolation with unit + Miniflare tests.

## Verification Log

- Pending implementation and `pnpm check --strict --browser=none` verification.
