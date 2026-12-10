# 2026-12-10 — Remote Headless MCP v12 Hardening (`apps/collector/src/mcp/**`)

**Tool / Model:** `[antigravity gemini-4-neon]` (swarm worker `contracts`)
**Branch:** `antigravity/feat-collector-mcp-v12-hardening`

## What I did

Audited and hardened the Remote Headless MCP server request handler, O'Neill habitat geometry helpers, and optional `RegionShardDO` presence hook inside `apps/collector/src/mcp/**`:

1. **Streamable HTTP JSON-RPC handler (`apps/collector/src/mcp/handler.ts`)**
   - Replaced substring `content-type.includes('application/json')` check with exact media-type parsing (`split(';')[0]?.trim().toLowerCase() === 'application/json'`) so spoofed headers such as `text/plain; foo=application/json` are rejected with HTTP `415`.
   - Enforced `Object.hasOwn` on JSON-RPC envelope (`id`, `jsonrpc`, `method`, `params`) and parameter (`uri`, `name`, `arguments`) reads.
   - Hardened `parseJsonRpcId` to reject overlong strings (`> 256` chars) and C0/DEL control characters (`0x00–0x1f`, `0x7f`) with HTTP `400` (`JSONRPC_INVALID_REQUEST`), and gated `notifications/initialized` on `!Object.hasOwn(req, 'id')` so a malformed `id` is never mistaken for an omitted notification.
   - Added `X-Content-Type-Options: nosniff` to the `202 Accepted` `notifications/initialized` response.
   - Validated `params.arguments` on both `tools/call` and `prompts/get` so arrays and primitives are rejected with HTTP `400` (`JSONRPC_INVALID_PARAMS`) instead of being forwarded downstream.
   - Stripped C0/DEL control characters and capped echoed `toolName` and `method` strings to `64` chars in error messages.
2. **O'Neill Option A/B habitat geometry (`apps/collector/src/mcp/habitat.ts`)**
   - Aligned `resolveHabitatBands` with canonical Option A/B parity (`ring-spec.ts` / WebMCP v11 / MCP Connect v5): explicit finite `bands < 2` (`0`, `0.5`, `1`) stay `1` (continuous Option A) even on `oneill-banded-v1`; finite `bands >= 2` floor and cap at `12`; omitted or non-finite `bands` default to `6` (`3L+3W`) on trimmed case-insensitive `oneill-banded-v1`.
   - Hardened `classifyHabitatStrip` and `describeHabitatGeometry` against non-finite / non-positive `circumferenceM`, `widthM`, and `radiusM`, using `floorMod` for strip index normalization.
3. **Optional 3D presence bridge (`apps/collector/src/mcp/presence-hook.ts`)**
   - Guarded `classifyWorldAccess` against nullish/array inputs and enforced `Object.hasOwn` lookups.
   - Added fail-closed finite guards on `params.pos.{ts0,s,u,h}` and `params.circumferenceM > 0` in `emitAgentPresencePose` so non-finite coordinates return `{ emitted: false, shardId: '' }` with zero callback or Durable Object calls.
4. **Regression tests (`apps/collector/src/mcp/mcp.test.ts`)**
   - Added end-to-end and unit regression coverage for all fixes above.

## Verification

- `pnpm exec biome check apps/collector/src/mcp/`: **0 issues**
- `pnpm exec tsc -p apps/collector/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `pnpm --filter @arcward/collector test` (incl. live `workerd` + D1): **34/34 files, 274/274 PASS** (`6.39 s`)
