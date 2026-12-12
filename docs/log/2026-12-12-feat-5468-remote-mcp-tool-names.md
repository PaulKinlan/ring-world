# Contract: Export Ordered `REMOTE_MCP_TOOL_NAMES` From `@arcward/capabilities` (#5468)

- **Date:** 2026-12-12
- **Issue:** `#5468`
- **Branch:** `antigravity/feat-5468-remote-mcp-tool-names`

## Summary

Added the shared, additive public wire-name tuple `REMOTE_MCP_TOOL_NAMES` (and `RemoteMcpToolName` key union) to `@arcward/capabilities` so both `apps/collector` (`#4867`) and `apps/web`'s connect panel (`#4866`) can consume a single source of truth without cross-app imports or leaking generated `arcward_*` prefixes into `/mcp`.

## Changes

- `packages/capabilities/src/remote-mcp.ts`: exports frozen ordered `as const` tuple `REMOTE_MCP_TOOL_NAMES` (exact 20 unprefixed public wire names matching `apps/collector/src/mcp/types.ts` and `apps/web/src/mcp-connect/model.ts`) and `type RemoteMcpToolName`. Zero schemas or handlers.
- `packages/capabilities/src/index.ts`: re-exports `REMOTE_MCP_TOOL_NAMES` and `type RemoteMcpToolName`.
- `packages/capabilities/src/remote-mcp.test.ts`: verifies exact 20-name order, uniqueness, unprefixed `snake_case` wire format, runtime immutability (`Object.isFrozen`), and exhaustive `Record<RemoteMcpToolName, true>` key-union binding.

## Checks

- Strictly scoped to `packages/capabilities/**` + `docs/log/2026-12-12-feat-5468-remote-mcp-tool-names.md` (zero edits to `packages/core`, `apps/web`, `apps/collector`, or root files).
- `CI=true pnpm install --frozen-lockfile && CI=true pnpm check` run on latest commit (recorded on PR).
