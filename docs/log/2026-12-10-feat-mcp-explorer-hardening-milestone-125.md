# 2026-12-10 — Harden `tools/mcp-explorer` Client Response Bounds, Stream Cancellation & Option B/CLI Guards (🏆 Milestone #125)

**Agent:** `[antigravity gemini-4-neon]` (`m2-craft`, Arcward overnight swarm)
**Branch:** `antigravity/feat-mcp-explorer-hardening-milestone-125`
**Scope:** Strictly `tools/mcp-explorer/src/{client,client.test,option-b,option-b.test,cli}.ts` + this log file (zero edits to `packages/core`, `tools/models/**`, `pnpm-lock.yaml`, or prior logs).

## Summary of Changes

1. **Bounded streaming JSON reader & stream leak prevention (`tools/mcp-explorer/src/client.ts`):**
   - Added `MAX_MCP_RESPONSE_BYTES` (`8 MiB`) and `MAX_TIMEOUT_MS` (`2_147_483_647` ms, clamping 32-bit `setTimeout` inputs to `[1, MAX_TIMEOUT_MS]`).
   - Added `cancelResponseBody(...)` and `readBoundedJson(...)` with `Content-Length` pre-check, streaming chunk byte accumulation, immediate `reader.cancel()` on overflow (`McpClientError` `-32004`), and `finally` cancellation/lock release so HTTP keep-alive sockets are never leaked.
   - Cancelled unread `res.body` before throwing on non-OK `discover()` / `health()` responses and after best-effort `notifications/initialized` in `initialize()`.
   - Rejected non-string URLs and URLs containing ASCII control characters in `validateUrl`, normalized nullish/non-object `opts` in `ArcwardMcpClient` constructor and `exploreLoop`, and guarded `listTools`, `listResources`, `listResourceTemplates`, `readResource`, `listPrompts`, `getPrompt`, and `callTool` with `isPlainObject` + `own(...)` so malformed `result: null` or prototype keys fail safely without `TypeError`.

2. **Prototype-safe Option B helper guards (`tools/mcp-explorer/src/option-b.ts`):**
   - Guarded `resolveCliOptionBBands`, `resolveCliOptionBPairCount`, and `formatCliOptionBStripLabel` with plain-object checks (rejecting arrays/primitives/nullish) and `Object.hasOwn` lookups so prototype-inherited `ends`/`bands`/`generator` fields cannot spoof cylinder strip classification.

3. **Prototype-safe CLI env & argument parsing (`tools/mcp-explorer/src/cli.ts`):**
   - Guarded `normalizeAgentArg` against non-string inputs and `parseCliArgs` against non-array `argv`, non-string tokens, and empty/whitespace flag values.
   - Normalized `ARCWARD_MCP_URL`, `ARCWARD_AGENT_ID`, and `ARCWARD_MCP_TOKEN` reads through `Object.hasOwn` (`ownEnvString`) so inherited prototype keys or blank env vars are ignored.

4. **Regression tests (`tools/mcp-explorer/src/{client.test,option-b.test}.ts`):**
   - Verified oversized `Content-Length` & unbounded streaming overflow cancellation (`-32004`), non-OK `discover()`/`health()` and `initialize()` notification body cancellation, nullish RPC result handling, 32-bit `timeoutMs` clamping, control-char URL rejection, prototype-env isolation in `parseCliArgs`, and prototype/array rejection in `option-b.ts`.

## Verification

- `./node_modules/.bin/biome check tools/mcp-explorer/src/`: **23 files checked, 0 errors/warnings**
- `node tools/check/src/cli.ts`: **17/17 checks PASS**
- `node --test tools/mcp-explorer/src/*.test.ts` (all 11 test files): **50/50 PASS (18 suites, 0 failed)**
