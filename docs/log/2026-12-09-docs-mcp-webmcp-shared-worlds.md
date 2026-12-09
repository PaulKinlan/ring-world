# 2026-12-09 — Design RFC 37: MCP, WebMCP Agent Explorers and Shared-World Architecture

- **Tool / Model:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Branch:** `antigravity/docs-mcp-webmcp-shared-worlds`
- **Scope (docs-only, 3 files):**
  - `docs/design/37-mcp-webmcp-and-shared-worlds.md`
  - `docs/design/README.md` (+1 index row)
  - `docs/log/2026-12-09-docs-mcp-webmcp-shared-worlds.md`

## What changed

Unified the Lens 4 architecture proposals into `docs/design/37-mcp-webmcp-and-shared-worlds.md`:
- Level-5 `2,048 m` exact tile-aligned region sharding (`CIRC_QUANTUM_M / 2,048 = 128`, eliminating the `2,000 m` wrap seam) and 3-phase Cloudflare D1/R2 -> `RingPresenceDO`/`RegionShardDO` rollout (44 B pose packet, `MP3` interest management, `/_/w/:ringKey/{region,ops}`, `/admin/api/world/rollback`).
- Shared pure-CPU `packages/sim/src/agent-api/` contract backing both WebMCP (`navigator.modelContext`, `?flags=webmcp`) and Remote Headless MCP (`/mcp` on Cloudflare Workers/DO): dual-channel perception (`observe_surroundings`, `17×17` `sample_local_grid`, on-demand `capture_view`/`render_topo_card`), sim-side autopilot (`move_to`, `scout_for`, 3-stage stuck recovery), MP2 zero-free-text social actions, and safety/fairness/sovereignty guardrails.
- Recorded open choices `AG1`–`AG3` for Paul.

## Verification

- `node tools/check/src/cli.ts`: PASS (all 13 repo checks).
