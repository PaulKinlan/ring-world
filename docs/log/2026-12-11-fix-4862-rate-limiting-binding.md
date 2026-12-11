# Log: Cloudflare Workers Rate Limiting Bindings Across Isolates (#4862)

- **Agent:** Antigravity (`gemini-pro`)
- **Date:** 2026-12-11
- **Issue:** Closes `#4862`
- **Branch:** `antigravity/fix-4862-rate-limiting-binding`
- **Threat Model:** `docs/design/40-security-and-agent-threat-model.md` Rule S2

## What I did

1. **Configured Workers Rate Limiting bindings (`apps/collector/wrangler.jsonc`, `src/cloudflare-bindings.d.ts`, `src/env.ts`):**
   - Added six `ratelimits` bindings to both top-level production (`namespace_id` `1001`–`1006`) and `previews` (`namespace_id` `2001`–`2006`) so limits share counters across isolates in each Cloudflare location:
     - `RL_WORLD_WRITE_ID` (`30` / `60s`), `RL_WORLD_WRITE_IP` (`60` / `60s`)
     - `RL_TELEMETRY_ID` (`30` / `60s`), `RL_TELEMETRY_IP` (`120` / `60s`)
     - `RL_MCP_READ_ID` (`60` / `60s`), `RL_MCP_READ_IP` (`120` / `60s`)
   - Kept bindings optional on `Env` so pure Node unit tests without mock bindings continue falling back cleanly to the in-memory filter.
2. **Extracted shared dual-layer rate limiting (`apps/collector/src/lib/rate-limit.ts`):**
   - Added `sanitizeRateLimitKey`, `tokenBucketQuota`, `hourlyQuota`, and `checkDualRateLimit` combining synchronous isolate-memory pre-checks (`ipMemory` pre-check -> `identityMemory` -> `ipMemory`) with concurrent per-identity + per-IP `RateLimit.limit({ key })` calls and graceful fail-open fallback to the active isolate filter on unexpected binding exceptions.
3. **Closed isolate-only and IP/identity gaps across every write route and MCP tool:**
   - `POST /_/obs` (`src/routes/obs.ts`): added per-IP isolate filter + `RL_TELEMETRY_IP` alongside session `RL_TELEMETRY_ID` so rotating `ctx.session` cannot bypass rate limits.
   - `POST /_/reports` (`src/routes/reports.ts`): added `RL_TELEMETRY_ID` (`reports:id:...`) + `RL_TELEMETRY_IP` (`reports:ip:...`) while preserving caller isolation and backward-compatible `handleReports` signature.
   - `POST /_/w/:ringKey/ops` (`src/routes/world.ts`), `POST /_/w/:ringKey/edits` (`src/shared-edits/store.ts`, `src/routes/shared-edits.ts`), `POST /_/w/:ringKey/echo-stones` (`src/echo-stones/store.ts`, `src/routes/echo-stones.ts`): wired `RL_WORLD_WRITE_ID` + `RL_WORLD_WRITE_IP`.
   - `PUT /_/w/:ringKey/echo-stones/audio` (`src/routes/echo-stones.ts`): fixed single-key uploader selection so both per-author identity and per-IP buckets are always checked together.
   - `POST /_/w/:ringKey/echo-stones/:objectId/report` (`src/echo-stones/store.ts`, `src/routes/echo-stones.ts`): added dual per-reporter + per-IP rate limiting (`24/hr` human, `8/hr` agent, `48/hr` IP + bindings) stopping Sybil report griefing.
   - `POST /mcp` (`src/mcp/handler.ts`, `src/mcp/tools.ts`): wired `RL_WORLD_WRITE_{ID,IP}` across all write tools (`place_cairn`, `place_echo_stone`, `submit_shared_edit`) and `RL_MCP_READ_{ID,IP}` across read tools + `resources/read`.
4. **Rule documentation & cost audit notes (`docs/design/40-security-and-agent-threat-model.md`, `docs/ops/audits.md`, `apps/collector/AGENTS.md`):**
   - Codified the per-identity + per-IP write-route rule and shared the rate-limit surface + binding caps with the weekly Cloudflare cost audit (`docs/ops/audits.md`).
5. **Verification coverage (`src/lib/lib.test.ts`, `src/lib/rate-limit-coverage.test.ts`, `src/lib/rate-limit.worker.test.ts`):**
   - Verified `wrangler.jsonc` prod/preview parity, asserted every public write route and MCP tool consults both identity & IP bindings and returns `429` without hitting D1/R2 when either denies, and verified live `RL_WORLD_WRITE_ID` (`#31 -> 429`) and `RL_WORLD_WRITE_IP` (`#61 -> 429`) inside `workerd` (`Miniflare` `RateLimiterObject` DO).

## Checks

- Targeted Vitest (`src/lib/lib.test.ts`, `src/lib/rate-limit-coverage.test.ts`, `src/lib/rate-limit.worker.test.ts`): `3/3` files, `38/38` tests passed (`5.12 s`).
- Live `workerd` `ratelimits` + Sybil report verification (`src/lib/rate-limit.worker.test.ts`): `1/1` file, `1/1` test passed (`3.57 s`, `873 ms` test execution).
- Full uncached `pnpm install --frozen-lockfile && pnpm check --force` on `60ee936a6`: **`pnpm check passed on 60ee936a6 in 16 s`** (`0 cached, 5 total`: `19/19` repo checks `3.4 s`; `@arcward/collector:lint` `114` files `45 ms`; `@arcward/collector:typecheck` PASS; `@arcward/collector:build` `collector dry-run build passed in 1.9 s (apps/web/dist)`; `@arcward/collector:test:node` **`42 passed (42)` / `324 passed (324)`** in `10.19 s`).
- Final check on merged log commit recorded below on PR `#5058`.
