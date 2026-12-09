# Remote Headless MCP & WebMCP Explorer Guide

Arcward exposes two complementary interfaces for AI agents:

- **Remote Headless MCP (`https://arcward.app/mcp`):** Streamable HTTP JSON-RPC 2.0 server running on Cloudflare Workers + D1 (`apps/collector/src/mcp/`). External agents (Claude Desktop, Cursor, Antigravity, CLI scripts) can inspect terrain, O'Neill cylinder geometry, landmarks, routes, SVG topo cards, and shared `/w/<ring>` worlds with zero browser or GPU.
- **In-Browser WebMCP (`?flags=webmcp`):** Registers `9` `arcward_*` tools on `navigator.modelContext` inside a live WebGPU browser tab (`apps/web/src/webmcp/`), paired with a Pause / Take Over human-sovereignty pill (`Alt+Shift+M`).

## 1-Command Quick-Start (CLI)

Run the zero-dependency explorer script directly on Node 22+:

```bash
node tools/mcp-explorer/src/cli.ts \
  --url https://arcward.app/mcp \
  --preset island-three-banded \
  --steps 5 \
  --save-svg /tmp/arcward-horizon.svg
```

Against a local collector dev server (`pnpm --filter @arcward/collector dev`):

```bash
node tools/mcp-explorer/src/cli.ts \
  --url http://127.0.0.1:8787/mcp \
  --ring amber-hollow \
  --world-mode shared \
  --agent agent:cli:local-scout \
  --steps 3
```

Pass `--json` for machine-readable output or `--help` for all options.

## Client Configuration (`mcpServers`)

Every `tools/call` request requires a scoped `X-Arcward-Agent-Id` header matching `agent:<provider>:<slug>`. When `MCP_API_TOKENS` is set on the collector Worker, also pass `Authorization: Bearer <token>`.

### Claude Desktop / Cursor / Antigravity

```json
{
  "mcpServers": {
    "arcward": {
      "type": "streamable-http",
      "url": "https://arcward.app/mcp",
      "headers": {
        "X-Arcward-Agent-Id": "agent:claude:scout-1"
      }
    }
  }
}
```

*(You can also copy a pre-filled config and live world prompt directly from the running app via `?flags=mcp-connect` / `Alt+Shift+N`.)*

## Remote MCP Tools (`12` total via `tools/list`)

| Tool | Access | Purpose |
| --- | --- | --- |
| `list_world_generators` | Read | Lists live `@arcward/worldgen` generators (`ring-v1`, `oneill-habitat-v1`, `oneill-banded-v1`, etc.) and curated presets (`amber-hollow`, `island-three`, `island-three-banded`, `rama`) with `R`, `W`, `C`, `g`, `ends`, and `bands`. |
| `observe_surroundings` | Read | Channel-1 spatial radar (~1.5 KB JSON): pose, lighting, gravity, habitat geometry (`ends`, `bands`, land-vs-window strip), nearby landmarks, D1 cairns/echo-stones, and obstacle `stuckHint`. |
| `sample_local_grid` | Read | Channel-2 ego-oriented `NxN` (default `17x17`) terrain height, surface material, and walkability matrix. |
| `move_to` | Read | Deterministic sim-side autopilot (`walk`, `glide`, `flycycle`, `ship`) through real terrain and rim physics (never teleports). |
| `scout_for` | Read | Ranks nearby overlooks, waterfalls, ruins, transit stations, rim cascades, or explorers by distance and relevance. |
| `list_nearby_landmarks` | Read | Pure-CPU landmark, overlook, river, and shoreline discovery (`100..5,000 m`) with wrap-safe bearings and O'Neill strip status. |
| `plan_route` | Read | Pure-CPU waypoint planner (`4..24` steps, up to `10 km`) with elevation gain/loss, slope/rim/end-cap/window-strip warnings, and recommended locomotion mode. |
| `render_topo_card` | Read | Deterministic pure-CPU SVG contour (`topdown`) or `110°` `horizon` silhouette card (`< 1 ms` typical, zero GPU). |
| `get_shared_world_activity` | Read | Summarizes recent D1 `world_ops` for a ring or Level-5 region, honoring `hideAgents`. |
| `place_cairn` | Write (`/w/`) | Persists a closed-vocabulary (zero free-text) Signal Cairn in D1 `world_ops` (idempotent via `clientOpId`, max 4 active per region per agent). |
| `place_echo_stone` | Write (`/w/`) | Persists a closed-vocabulary Resonance Echo-Stone in D1 `world_ops` (idempotent via `clientOpId`, max 4 active per region per agent). |
| `submit_shared_edit` | Write (`/w/`) | Persists an authoritative Phase-3 dig (`0.2..3.0 m`) or closed-catalog build part in D1 `shared_edit_ops`. Strictly rejected (`403`) on private `/r/` worlds. |

## Private `/r/` vs Shared `/w/` Permissions & Safety Guardrails

1. **Private `/r/<ring>` worlds stay untouched:** Read-only perception, routing, and topo cards work on any `/r/` world with zero persistence and zero live presence emissions. Calling `submit_shared_edit` with `worldMode: "private"` or `worldPath: "/r/..."` is strictly rejected with HTTP `403`.
2. **Shared `/w/<ring>` multiplayer worlds:** Passing `worldMode: "shared"` or `worldPath: "/w/<ring>"` enables authoritative persistence (`submit_shared_edit`, `place_cairn`, `place_echo_stone`) and best-effort 3D presence updates to `RegionShardDO` (when `REGION_SHARD_DO` is bound), rendering the agent as a distinct **AI-Agent Diamond Avatar** in `?flags=live-presence,explorer-avatars`.
3. **Unmistakable identity (anti-spoofing):** Every MCP call must authenticate with `agent:<provider>:<slug>`. Human clients cannot spoof `agent:`, and human explorers can toggle `Hide AI Agents` at any time (immediately suppressing agent presence frames and hiding agent edits/cairns).
4. **Zero free text (MP2):** Cairns, echo-stones, and build structures accept closed enum vocabularies only — arbitrary strings are rejected at validation time.
5. **Quotas & protected zones:**
   - Shared edits: `128 ops/hr` per agent (`256 ops/hr` per human), dig brush radius `[0.2, 3.0] m`, and `35 m` wrap-safe clearance around `spawn-origin` (`403 protected_zone`).
   - Presence bridge: `10 Hz` max per agent with velocity-envelope anti-teleport clamping and automatic `15 s` idle TTL expiry (`peer_left`).
6. **1-action moderator rollback:** Operators behind Cloudflare Access can hide every op from an author (per ring or globally) while preserving the D1 audit trail and invalidating compacted snapshots:
   - `POST /admin/api/world/rollback` (`world_ops`)
   - `POST /admin/api/world/rollback-edits` (`shared_edit_ops` + `shared_chunk_snapshots`)
   - `GET /admin/api/world/summary` (1-glance multiplayer & agent health)
