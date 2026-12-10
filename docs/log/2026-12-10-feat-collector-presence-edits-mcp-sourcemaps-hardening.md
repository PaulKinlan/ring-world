# 2026-12-10 — Harden Collector Presence DOs, Shared Edits, MCP & Sourcemaps (#122)

- **Agent:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Branch:** `antigravity/feat-collector-presence-edits-mcp-sourcemaps-hardening`

## Summary

Hardened `apps/collector/src/{presence-do,shared-edits,mcp,sourcemaps}/**` (100% file-disjoint from `#4423`, zero edits to `wrangler.jsonc` or `env.ts`):

1. **`apps/collector/src/presence-do/{codec,agent-bridge,ring-presence-do,region-shard-do}.ts`:**
   - `codec.ts`: guarded non-object/array `pkt` and non-integer/`NaN` `byteOffset` in `encodePosePacket` (previously `NaN` bypassed bounds checks and coerced to `0` in `DataView`, silently overwriting bytes `0..43`); guarded non-array `peers` and non-finite `distM` in `selectInterestTiers`.
   - `agent-bridge.ts`: replaced raw property reads with `Object.hasOwn` (`own`) across `validateHeadlessAgentPoseInput` and required `undefined` (not `null`) to default `velS`/`velU`/`velH`.
   - `ring-presence-do.ts`: wrapped `new URL(request.url)` in `try/catch` returning `400` JSON; fixed `#ensureLoaded()` setting `#loaded = true` *before* awaiting `storage.get(...)` (which permanently poisoned DO hydration on a single transient storage error); guarded nullish/array constructor `opts`, finite `nowMs`, and `Object.hasOwn` reads on heartbeat payloads & `exactPos`.
   - `region-shard-do.ts`: wrapped `new URL(request.url)` in `try/catch` returning `400` JSON, trimmed `Upgrade` header before comparison, and guarded nullish/array constructor `opts`.
2. **`apps/collector/src/shared-edits/{validate,store}.ts`:**
   - `validate.ts`: replaced raw property reads with `Object.hasOwn` (`own`), rejected explicit `null` for `strength`/`yawDeg` (only `undefined` defaults), and normalized `-0 -> 0` in `yawDeg` and `chunkAndRegionForPos`.
   - `store.ts`: guarded `HourlyEditRateLimiter` constructor `humanLimit`/`agentLimit`/`maxKeys` and `allow`/`remaining` `nowMs` against `NaN`/non-finite values (previously `NaN` limits bypassed quotas forever).
3. **`apps/collector/src/mcp/{handler,presence-hook}.ts`:**
   - `presence-hook.ts`: cancelled `stub.fetch(...)` response body stream (`await res.body?.cancel().catch(() => {})`) to prevent Cloudflare Workers subrequest stream leaks on `/w/` agent presence poses.
   - `handler.ts`: added `X-Content-Type-Options: nosniff` on all JSON-RPC & `405` responses (+ `Cache-Control: no-store` & `MCP-Protocol-Version` on `405`), eliminated length/early-return timing leaks in `constantTimeEqual` / `authorizeBearer`, guarded `typeof env?.MCP_API_TOKENS === 'string'`, and sanitized/bounded `500` error messages.
4. **`apps/collector/src/sourcemaps/{map,store}.ts`:**
   - `map.ts`: rejected JSON arrays (`Array.isArray(raw)`) and used `Object.hasOwn` in `parseSourceMap`.
   - `store.ts`: rejected ASCII control chars (both raw and percent-decoded) in `privateMapPath` and enforced `http:`/`https:` origin protocol in `createAssetsMapStore`.

## Verification

- `./node_modules/.bin/biome check` (`14` touched files): **0 issues**
- `./node_modules/.bin/tsc -p apps/collector/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/vitest run --root apps/collector src/sourcemaps/ src/shared-edits/ src/presence-do/ src/mcp/`: **13/13 files, 85/85 tests PASS (`3.52 s`, including live `workerd` + D1 E2E!)**
