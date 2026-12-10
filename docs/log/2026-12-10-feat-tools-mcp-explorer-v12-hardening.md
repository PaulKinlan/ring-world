# 2026-12-10 — MCP Explorer CLI v12 Hardening (`tools/mcp-explorer/src/**`)

**Tool / Model:** `[antigravity gemini-4-neon]` (swarm worker `contracts`)
**Branch:** `antigravity/feat-tools-mcp-explorer-v12-hardening`

## What I did

Completed the 4-way MCP v12 sweep (alongside `mcp-connect`, `webmcp`, and `collector/mcp`) by hardening `tools/mcp-explorer/src/{option-b.ts,v11.ts,client.ts}` and expanding unit tests:

1. **O'Neill Option A/B parity (`tools/mcp-explorer/src/option-b.ts`)**
   - Exported `MAX_CLI_OPTION_B_BANDS = 12`.
   - Aligned `resolveCliOptionBBands` with canonical Option A/B parity: explicit finite `bands < 2` (`0`, `0.5`, `1`) remain `1` continuous even on `oneill-banded-v1`; finite `bands >= 2` floor and cap at `12`; omitted or non-finite `bands` default to `6` (`3L+3W`) on trimmed case-insensitive `oneill-banded-v1`.
   - Added nullish-spec optional-chain guards to `resolveCliOptionBBands`, `resolveCliOptionBPairCount`, and `formatCliOptionBStripLabel`.
2. **Hosted health & signed shared-world URL safety (`tools/mcp-explorer/src/v11.ts`)**
   - Enforced `Object.hasOwn` lookups across `parseHostedHealthPayload` and stripped C0/DEL control characters (`0x00–0x1f`, `0x7f`) in `safeStr` so untrusted `/health` or `/mcp` payloads cannot inject ANSI escapes or CRLF into CLI stdout.
   - Hardened `buildSignedCliSharedWorldUrl` to guard non-string `ringKey`, strip control characters and `#` fragment injection from `search`, and reject any C0/DEL control character in `hash`.
   - Hardened `formatHostedHealthReport` to sanitize server discovery strings and guard non-array `discovery.tools`.
3. **Streamable HTTP JSON-RPC client & `exploreLoop` hardening (`tools/mcp-explorer/src/client.ts`)**
   - Rejected `bearerToken` values containing C0/DEL control characters in `ArcwardMcpClient` constructor (`RangeError`).
   - Enforced `Object.hasOwn` on JSON-RPC response `error` / `result` envelopes, sanitized control characters in RPC error messages, and required an own `result` key on `200 OK` responses (throwing `McpClientError -32600` instead of returning `undefined`).
   - Wrapped `discover()` and `health()` JSON parsing and plain-object validation to throw `McpClientError` cleanly on non-JSON or malformed envelopes.
   - Guarded `exploreLoop` against `NaN`/`Infinity` `steps` (falling back to default `3`) and `NaN` `bands` (omitting non-finite `bands` from tool payloads).
4. **Regression tests (`tools/mcp-explorer/src/{option-b,v11,client}.test.ts`)**
   - Added unit and end-to-end mock-transport regression coverage for every fix above.

## Verification

- `pnpm exec biome check tools/mcp-explorer/src/`: **23 files, 0 issues**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `node --test tools/mcp-explorer/src/*.test.ts`: **11/11 files, 18/18 suites, 49/49 PASS** (`250 ms`)
