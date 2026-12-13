# 2026-12-13: Fix #5813 — Separate Sidekick Status Polling Rate Limit From Writes

- **Issue:** [#5813](https://github.com/PaulKinlan/ring-world/issues/5813) (`bug`, `size-S`, `found`)
- **Author:** `[antigravity gemini-flash-next]`
- **Branch:** `antigravity/fix-5813-sidekick-status-rate-limit`
- **Owns:**
  - `apps/collector/src/sidekick-do/route.ts`
  - `apps/collector/src/sidekick-do/sidekick-do.test.ts`
  - `apps/collector/src/sidekick-do/sidekick-do.worker.test.ts`
  - `docs/log/2026-12-13-fix-5813-sidekick-status-rate-limit.md`

## Root Cause

`handleSidekickDoRequest` in `apps/collector/src/sidekick-do/route.ts` routed all Sidekick DO endpoints (`handoff`, `take-back`, `ack`, and read-only `GET /_/sidekick/:id/status`) through the same low-burst write limiters (`writeOwnerLimiter = new RateLimiter(20, 0.5)`, `writeIpLimiter = new RateLimiter(40, 1)`) and Cloudflare write bindings (`RL_WORLD_WRITE_ID` / `RL_WORLD_WRITE_IP`). Polling `GET /status` every `150 ms` in `sidekick-do.worker.test.ts` could exhaust the 20-token burst if DO alarms took longer than ~`3.3 s` under parallel `pnpm check` load, returning `429` and starving write operations.

## Changes Made

1. **`apps/collector/src/sidekick-do/route.ts`**
   - Added dedicated higher-burst isolate read limiters (`readOwnerLimiter = new RateLimiter(240, 10)` and `readIpLimiter = new RateLimiter(480, 20)`) and optional `readOwnerLimiter` / `readIpLimiter` overrides on `SidekickDoRouteOptions`.
   - Split `parsed.action === 'status'` onto `readOwnerLimiter` / `readIpLimiter` and `env.RL_MCP_READ_ID` / `env.RL_MCP_READ_IP` (`sidekick:read:id:` / `sidekick:read:ip:` keys), leaving `handoff`, `take-back`, and `ack` strictly on `writeOwnerLimiter` / `writeIpLimiter` and `env.RL_WORLD_WRITE_ID` / `env.RL_WORLD_WRITE_IP`.
2. **`apps/collector/src/sidekick-do/sidekick-do.test.ts`**
   - Updated rate-limit rejection assertions to cover both `readIpLimiter` / `RL_MCP_READ_ID` on `GET /status` and `ipLimiter` / `RL_WORLD_WRITE_ID` on write actions, asserting `GET /status` does not invoke `RL_WORLD_WRITE_ID`.
   - Added `'isolates GET /status read rate limits from write actions and prevents polling starvation'` verifying `40` zero-elapsed-time `GET /status` polls all return `200`, all `19` remaining write tokens remain available (`21st` write fails `429`), `GET /status` continues returning `200` while writes are rate-limited, and `readOwnerLimiter` still fails closed (`429`) when its own read quota is exhausted.
3. **`apps/collector/src/sidekick-do/sidekick-do.worker.test.ts`**
   - Widened the Miniflare DO status polling interval from `150 ms` to `300 ms` (`<= 50` polls across the `15_000 ms` timeout, staying within `RL_MCP_READ_ID`'s `60/60s` limit even in worst-case stall runs).

## Verification Observed

- `pnpm biome check --write apps/collector/src/sidekick-do`: checked 11 files, clean.
- `pnpm --filter @arcward/collector exec vitest run src/sidekick-do/sidekick-do.test.ts`: `1/1` file passed, `7/7` tests passed (`170 ms` test execution, `3.30 s` total).
- `pnpm --filter @arcward/collector exec vitest run src/sidekick-do/sidekick-do.worker.test.ts src/lib/rate-limit-coverage.test.ts`: `2/2` files passed, `4/4` tests passed (`sidekick-do.worker.test.ts` `1/1` in `2709 ms`, `rate-limit-coverage.test.ts` `3/3` in `115 ms`).
- `pnpm --filter @arcward/collector typecheck`: passed cleanly.
- Full workspace off-GPU `pnpm check --strict --browser=none` check receipt recorded in PR comments once executed on committed HEAD.
