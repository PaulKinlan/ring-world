# 2026-12-13 — `collector-sidekick-shared-edits` (#4880)

- **Tool / Model:** `[antigravity gemini-flash-next]`
- **Branch:** `antigravity/feat-4880-collector-sidekick-shared-edits`
- **Issue:** `#4880` (`docs/tasks/collector-sidekick-shared-edits.md`)
- **Design:** `docs/design/39-ai-sidekicks.md` (§7 & §9), `docs/design/37-mcp-webmcp-and-shared-worlds.md` (§4)

## Plan

1. Report out-of-owns wiring gaps discovered against `sidekick-do.ts`, `region-shard-do.ts`, and `shared-edits/validate.ts` in a `found` issue (`AGENTS.md`).
2. Write unit & real Miniflare/`workerd` two-client integration tests first in `apps/collector/src/sidekick-do/shared/{shared-edits-bridge.test.ts,shared-edits-bridge.worker.test.ts}`.
3. Implement `apps/collector/src/sidekick-do/shared/{types.ts,adapter.ts,bridge.ts,public.ts,dev-harness.ts}` (`SidekickDO -> RegionShardDO` bridge enforcing verified `#4859` ownership, active server lease, `/w/`-only scope guard, seam-safe Level-5 shard derivation, canonical `agent:<ownerId>:<slot>` identity, `4 burst + 0.1/s` + `128/hr` agent limits, `35 m` protected zones, idempotent retries, `hideAgents` filtering, stop-on-refusal job halting, and admin-only rollback).
4. Verify off-GPU (`pnpm check --strict --browser=none`) and record two-client sequence, refusal, rollback, and CPU slice cost measurements.
