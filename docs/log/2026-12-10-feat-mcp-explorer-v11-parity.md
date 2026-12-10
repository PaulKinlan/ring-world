# 2026-12-10 — MCP Explorer CLI v11 Parity (`26/26` WASM Generators, Option B Auto-Avoid, Signed `/w/` Coords & `health` Command)

Tool/model: `[antigravity gemini-4-neon]` (swarm worker `contracts`).

## What changed

Completed the 4-way MCP parity sweep (`WebMCP v10` `#3779`, `MCP Connect v8` `#3820`, `Remote MCP v11` `#3840`, and `MCP Explorer CLI v11`) strictly inside `tools/mcp-explorer/` (zero third-party dependencies, native Node 22+):

1. **New module `tools/mcp-explorer/src/v11.ts`:**
   - Added `CLI_CURATED_WASM_GENERATORS` covering **100% (`26/26`)** of built-in `@arcward/worldgen` WASM generators (incl. `bioluminescent-fjords-v1`, `redwood-calderas-v1`, `mangrove-deltas-v1`, `obsidian-steppes-v1`) with prototype-safe `hasCuratedCliGenerator` (`Object.hasOwn`) + deterministic `27+` custom fallback via `resolveCliGeneratorInfo`.
   - Exported `extractSafeCliCoordinateTail` & `buildSignedCliSharedWorldUrl` preserving canonical signed decimal `/<sector>/<x>,<y>` coordinates (e.g. `-2.5,1` and `-127.501,-11.763`) while strictly rejecting `..`, `--`, control chars, `> 48` chars, and `> 2` segments.
   - Added strict `parseHostedHealthPayload` (matching `#3699` `GET /health` + `https://github.com/.../commit/...` validation), non-throwing `fetchHostedHealthReport`, and `formatHostedHealthReport` (`text` & `--json`).
2. **Option B `3L+3W` auto-avoid safety (`option-b.ts`, `expedition.ts`):**
   - Added case/whitespace-safe `oneill-banded-v1` normalization and `shouldAutoAvoidOptionBWindows` in `option-b.ts`, wired into `runAutonomousExpedition` (`expedition.ts`) so defaulted `oneill-banded-v1` (omitted `bands`) automatically sets `avoidWindowStrips: true` while respecting explicit `bands: 1` Option A cylinders.
3. **Hosted `/health` client method & `health` CLI subcommand (`client.ts`, `cli.ts`):**
   - Added `ArcwardMcpClient.health()` targeting `${origin}/health` with AbortController timeout and enriched `McpDiscoveryInfo` / `McpServerInfo` with additive `build`, `healthEndpoint`, and `worldgen` metadata.
   - Added `node tools/mcp-explorer/src/cli.ts health --url <endpoint> [--json]` subcommand.
4. **Tests (`tools/mcp-explorer/src/v11.test.ts`):**
   - Added Node test coverage for `26/26` curated generators + prototype safety + `27+` fallback, defaulted `oneill-banded-v1` Option B auto-avoid during `explore`, signed-coordinate `/w/` preservation & traversal/`--` rejection, and `health` subcommand (`text`, `--json`, and offline graceful fallback).

## Verification

- `node tools/check/src/cli.ts`: `17/17 PASS`
- `pnpm exec biome check tools/mcp-explorer/`: `23 files`, `0` issues
- `pnpm exec tsc --noEmit --target es2022 --module nodenext --moduleResolution nodenext --allowImportingTsExtensions --strict --skipLibCheck --types node tools/mcp-explorer/src/*.ts`: `0` errors
- `node --test tools/mcp-explorer/src/*.test.ts`: `18/18` suites, `48/48` tests PASS (`246 ms`)
