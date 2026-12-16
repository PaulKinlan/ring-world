# Collector MCP tools modular split (#7069, Refs #5374)

## Summary

Modularized `apps/collector/src/mcp/tools.ts` (`1,552` LOC — the final `>= 1,500` LOC file in the repository) into acyclic `<= 600` LOC modules under `apps/collector/src/mcp/tools/`:

- `apps/collector/src/mcp/tools/common.ts` (`288` LOC): shared execution error/outcome/option types, scoped default rate limiters, deterministic ID/presence helpers, shared argument validators (`parseOptionalRingKeyParam`, `parseOptionalBandsParam`, `parseOptionalEndsParam`, `parseNavigationTarget`), and `withPosition`/`withSession` wrappers.
- `apps/collector/src/mcp/tools/catalog-tools.ts` (`303` LOC): catalog, preview, comparison, scenic circuit, vista, orbital launch, and shared-world listing handlers.
- `apps/collector/src/mcp/tools/world-write-tools.ts` (`491` LOC): shared-world write persistence (`persistAgentWorldOp`), per-world activity queries (`querySharedWorldActivity`), and `submit_shared_edit`, `place_cairn`, `place_echo_stone`, `get_shared_world_activity`.
- `apps/collector/src/mcp/tools/session-tools.ts` (`233` LOC): `observe_surroundings`, `list_nearby_landmarks`, `plan_route`, `get_habitat_profile`, `sample_local_grid`, `scout_for`, `move_to`, `render_topo_card`.
- `apps/collector/src/mcp/tools.ts` (`95` LOC): thin registry & rate-limit dispatch barrel preserving all exported types and runtime symbols (`executeMcpTool`, `MCP_TOOLS`, `isMcpToolName`, `MCP_WRITE_TOOL_NAMES`).
- `apps/collector/src/mcp/tools-barrel.test.ts` (`70` LOC): verifies export parity (`20` tools, `3` write tools), `<= 600` LOC cap, acyclic module DAG, and zero `performance.now()` calls.
- `tools/check/src/ratchets/god-files-allowlist.json`: removed `"apps/collector/src/mcp/tools.ts": 1552`.

## Verification

- `pnpm --filter @arcward/collector typecheck`: passed.
- `biome check` across all touched files: clean.
- Targeted `@arcward/collector` tests (`tools-barrel`, `mcp`, `mcp-v3` E2E workerd+D1, `mcp-v4`, `compare-brief`, `scenic-circuit`, `vista-profile`, `v9-orbital-shared-transit`, `rate-limit-coverage`): all passed.
- Stage-1 check (`--strict --browser=none`, `0` Chromium): recorded on the PR.
