# 2026-12-13: Fix #5813 — Separate Sidekick Status Polling Rate Limit From Writes

- **Issue:** [#5813](https://github.com/PaulKinlan/ring-world/issues/5813) (`bug`, `size-S`, `found`)
- **Author:** `[antigravity gemini-flash-next]`
- **Branch:** `antigravity/fix-5813-sidekick-status-rate-limit`
- **Owns:**
  - `apps/collector/src/sidekick-do/route.ts`
  - `apps/collector/src/sidekick-do/sidekick-do.test.ts`
  - `apps/collector/src/sidekick-do/sidekick-do.worker.test.ts`
  - `docs/log/2026-12-13-fix-5813-sidekick-status-rate-limit.md`

## Problem Summary

`handleSidekickDoRequest` in `apps/collector/src/sidekick-do/route.ts` applied the low-burst write limiters (`writeOwnerLimiter = new RateLimiter(20, 0.5)` and `writeIpLimiter = new RateLimiter(40, 1)`) and `RL_WORLD_WRITE_ID` / `RL_WORLD_WRITE_IP` bindings to all Sidekick DO actions, including read-only `GET /_/sidekick/:id/status` polling. Under heavy parallel test load, `sidekick-do.worker.test.ts` polling every `150 ms` could exhaust the 20-token burst bucket and fail with HTTP `429`.

## Plan

1. Separate read-only `status` checks onto dedicated higher-burst isolate read limiters (`readOwnerLimiter` / `readIpLimiter`) and read rate-limit bindings (`RL_MCP_READ_ID` / `RL_MCP_READ_IP`) while keeping all write actions (`handoff`, `take-back`, `ack`) strictly on `writeOwnerLimiter` / `writeIpLimiter` and `RL_WORLD_WRITE_ID` / `RL_WORLD_WRITE_IP`.
2. Add unit tests in `sidekick-do.test.ts` confirming `GET /status` polling does not starve write actions, enforces its own read limiters, and keeps writes strictly bounded by write limiters.
3. Widen polling interval in `sidekick-do.worker.test.ts` (`150 ms` -> `250 ms`) and verify deterministically under Miniflare/`workerd`.

## Verification Log

- Pending implementation and `pnpm check --strict` verification.
