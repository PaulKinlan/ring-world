# Remote Headless MCP & WebMCP Explorer Guide

Arcward exposes two complementary interfaces for AI agents:

- **Remote Headless MCP (`https://arcward.app/mcp`):** Streamable HTTP JSON-RPC 2.0 server running on Cloudflare Workers + D1 (`apps/collector/src/mcp/`) implementing **MCP 2025-03-26**: **`20` headless tools**, **`2` static resources + `5` dynamic URI templates** (`7` total via `resources/list`, `resources/templates/list`, `resources/read`), and **`5` mission prompts** (`prompts/list`, `prompts/get`) across all **`27`** built-in `@arcward/worldgen` generators. External agents (Claude Desktop, Cursor, Antigravity, CLI scripts) can plan multi-waypoint scenic circuits, coordinate multi-agent parties, compare biomes side-by-side, pull 1-page expedition briefings, inspect O'Neill cylinder astrophysics, landmarks, window-strip-safe routes, SVG topo cards, and live shared `/w/<ring>` collaboration with zero browser or GPU.
- **In-Browser WebMCP (`?flags=webmcp`):** Registers **`21` `arcward_*` tools** on `navigator.modelContext` inside a live WebGPU browser tab (`apps/web/src/webmcp/`), paired with a Pause / Take Over human-sovereignty pill (`Alt+Shift+M`).

## 1-Command Quick-Start (`tools/mcp-explorer`)

Run the zero-dependency standalone CLI natively on Node 22+ (no install required):

### Compare registered pluggable world generators, astrophysics & previews

```bash
node tools/mcp-explorer/src/cli.ts compare-generators --url https://arcward.app/mcp
node tools/mcp-explorer/src/cli.ts habitat-profile --url https://arcward.app/mcp --ring island-three-banded --ends caps --bands 6
node tools/mcp-explorer/src/cli.ts preview-generator --url https://arcward.app/mcp --generator oneill-banded-v1 --seed island-three-demo --ends caps --bands 6
```

### Read native MCP resources, render prompts & join live shared-world expeditions

```bash
node tools/mcp-explorer/src/cli.ts resources --url https://arcward.app/mcp
node tools/mcp-explorer/src/cli.ts resources --url https://arcward.app/mcp --read arcward://guide/navigation
node tools/mcp-explorer/src/cli.ts resources --url https://arcward.app/mcp --read arcward://world/island-three-banded/profile --json
node tools/mcp-explorer/src/cli.ts resources --url https://arcward.app/mcp --read arcward://world/island-three-banded/activity --json

node tools/mcp-explorer/src/cli.ts prompts --url https://arcward.app/mcp
node tools/mcp-explorer/src/cli.ts prompts --url https://arcward.app/mcp --get explore-ringworld --ring amber-hollow --goal overlook
node tools/mcp-explorer/src/cli.ts prompts --url https://arcward.app/mcp --get survey-oneill-cylinder --ring island-three-banded --bands 6
node tools/mcp-explorer/src/cli.ts prompts --url https://arcward.app/mcp --get compare-world-biomes --ends caps
node tools/mcp-explorer/src/cli.ts prompts --url https://arcward.app/mcp --get join-live-expedition --ring island-three-banded

# Inspect live Human vs AI Agent shared-world activity & Option B safe coordinates
node tools/mcp-explorer/src/cli.ts activity --url https://arcward.app/mcp --author all --limit 15
node tools/mcp-explorer/src/cli.ts activity --url https://arcward.app/mcp --ring island-three-banded --author human

# Plan a collaborative expedition toward the newest community landmark (auto-enables avoidWindowStrips on banded O'Neill cylinders)
node tools/mcp-explorer/src/cli.ts join --url https://arcward.app/mcp --ring island-three-banded --goal survey --avoid-windows

# Fetch a 1-page LLM-ready field briefing, compare up to 6 biomes, or plan a multi-waypoint circuit & party expedition
node tools/mcp-explorer/src/cli.ts brief --url https://arcward.app/mcp --ring island-three-banded
node tools/mcp-explorer/src/cli.ts compare-live --url https://arcward.app/mcp --generators oneill-banded-v1,alpine-fjord-v1,mesa-buttes-v1 --ring island-three-banded --ends caps --bands 6
node tools/mcp-explorer/src/cli.ts circuit --url https://arcward.app/mcp --ring island-three-banded --stops 6 --mode soar --ends caps --bands 6
node tools/mcp-explorer/src/cli.ts party --url https://arcward.app/mcp --ring island-three-banded --party-size 4 --goal aerial-survey
```

### Run an autonomous multi-step expedition journal

```bash
node tools/mcp-explorer/src/cli.ts explore \
  --url https://arcward.app/mcp \
  --ring island-three-banded \
  --agent scout-1 \
  --steps 5 \
  --format md
```

Explore a shared `/w/<ring>` world, leave a Phase-3 alloy beacon mount at the final overlook, and capture a pure-CPU SVG horizon card:

```bash
node tools/mcp-explorer/src/cli.ts explore \
  --url https://arcward.app/mcp \
  --ring amber-hollow \
  --agent agent:cli:scout-1 \
  --steps 4 \
  --leave-beacon \
  --save-svg /tmp/arcward-horizon.svg \
  --format text
```

Run `pnpm dev` from the repository root. In a second terminal, use the dev server's `/mcp` proxy to reach the local collector (adjust the port if Vite prints a different one):

```bash
node tools/mcp-explorer/src/cli.ts explore \
  --url http://localhost:5173/mcp \
  --ring amber-hollow \
  --agent local-scout \
  --steps 3 \
  --format json
```

Pass `--help` for all options (`--generator`, `--generators`, `--stops`, `--loop`, `--no-loop`, `--party-size`, `--ends`, `--bands`, `--avoid-windows`, `--read`, `--get`, `--goal`, `--author`, `--limit`, `--mode`, `--card`, `--token`, `ARCWARD_MCP_URL`, `ARCWARD_AGENT_ID`, `ARCWARD_MCP_TOKEN`).

## Client Configuration (`mcpServers`)

For anonymous reads, `X-Arcward-Agent-Id: agent:<provider>:<slug>` is a rate-limit label, not an authenticated identity. If `MCP_API_TOKENS` gates reads, supply a read key as `Authorization: Bearer <key>`. It never authorizes a write.

**Write tools need a delegated bearer**, including in dev (`place_cairn`, `place_echo_stone`, `submit_shared_edit`; design 40 A5). The Worker ignores claimed authors. Only delegated agents can emit presence. Per-agent and per-IP limits still apply.

1. Operator: set separate strong random `IDENTITY_SECRET` Worker secrets for production and preview. Set `MCP_WRITE_TOKENS` to comma-separated **bootstrap** keys. If the deployment also requires `MCP_API_TOKENS`, include the bootstrap key in both lists. Neither secret belongs in the game or agent configuration. Without the signing secret, human writes return 503; without bootstrap configuration, no remote agent tokens can be issued. Only local `ENV=dev` supplies a fallback signing key and permits exchange without a bootstrap key.
2. Owner: `POST /_/mcp/token` on the same origin as `/mcp`, with `Content-Type: application/json`, `{}` and `Authorization: Bearer <bootstrap key>`. Retain the `arcward_id` HttpOnly cookie between exchanges. A new cookie means a new owner. The no-store JSON response contains `{agentId, token, expiresAt}` (Unix milliseconds). The first version gives each owner one stable slot `agent:<playerId>:1`. A player rollback includes that slot; an agent rollback only affects the agent.
3. Give the agent **only** `token`, via `ARCWARD_MCP_TOKEN` or the client's bearer configuration. It authorizes that agent's `tools/call` and shared-world writes for 15 minutes on this origin, not account access or token renewal. Never log it. Renew from the owner session. Operators can revoke a slot immediately by adding the full `agentId` to `MCP_REVOKED_AGENTS` (comma-separated); leave it there until outstanding credentials expire. Rotating `IDENTITY_SECRET` invalidates all sessions and tokens. A browser with an invalid cookie must clear it to start a new anonymous identity.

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

## Remote Headless MCP Tools (`20` total via `tools/list`)

| Tool | Access | Purpose |
| --- | --- | --- |
| `list_world_generators` | Read | Lists registered `@arcward/worldgen` generators, including `27` built-ins (`ring-v1`, `oneill-habitat-v1`, `oneill-banded-v1`, `archipelago-v1`, `canyon-rift-v1`, `alpine-fjord-v1`, `terraced-garden-v1`, `mesa-buttes-v1`, `basalt-columns-v1`, `salt-flats-v1`, `cloud-forest-v1`, etc.) and curated presets (`amber-hollow`, `island-three`, `island-three-banded`, `rama`) with `R`, `W`, `C`, `g`, `ends`, and `bands`. |
| `compare_world_generators` | Read | Evaluates up to `6` registered `@arcward/worldgen` generators side-by-side in ONE pure-CPU round-trip: returns `minH`, `maxH`, `meanH`, `reliefM`, `landFraction`/`waterFraction`, Option B ground-safe `safePos`, and canonical `launchUrl`. |
| `plan_scenic_circuit` | Read | Deterministically computes a wrap-safe `3..6`-stop scenic expedition circuit (`fly`, `soar`, `walk`, `loop`, `open`/`rim`/`caps`, `bands`) with Option B land-strip targeting (normalizing even `6` & odd `3` bands -> `3L+3W`), cylinder ceiling clamping `<= 0.85 * R`, total distance, estimated duration, and canonical `shareUrl`. |
| `preview_world_generator` | Read | Dynamically validates any registered `@arcward/worldgen` generator (`seed`, `ends`, `bands`), samples a deterministic 64-point terrain elevation & ocean-fraction preview, reports `supportsEnds`/`supportsBanded`, and returns a canonical shareable `launchUrl` (`?gen=<id>&flags=living-explore,...`; capped worlds add `ends=caps&cylinder=<preset>`, and `bands=N` when `bands >= 2`). |
| `get_habitat_profile` | Read | Derives physical Ringworld / O'Neill astrophysics from `RingSpec`: radius, diameter, circumference, rim speed, spin period, day length, centrifugal gravity `g(h)` at `0 / 500 / 1,500 / 0.9R`, Coriolis acceleration `2 * omega * v`, and Option B `bands >= 2` land/window strip geometry. |
| `observe_surroundings` | Read | Channel-1 spatial radar (~1.5 KB JSON): pose, lighting, gravity, habitat geometry (`ends`, `bands`, land-vs-window strip), nearby landmarks, D1 cairns/echo-stones, and obstacle `stuckHint`. |
| `sample_local_grid` | Read | Channel-2 ego-oriented `NxN` (default `17x17`) quantized terrain height (`originHeightM + elevDeltaDm * 0.1`), surface material codes (`W/S/G/R/I/F/B`), and walkability matrix. |
| `move_to` | Read | Deterministic sim-side autopilot (`walk`, `glide`, `flycycle`, `ship`) through real terrain and rim physics (never teleports). |
| `scout_for` | Read | Ranks nearby overlooks, waterfalls, ruins, transit stations, rim cascades, or explorers by distance and relevance. |
| `list_nearby_landmarks` | Read | Pure-CPU landmark, overlook, river, and shoreline discovery (`100..5,000 m`) with wrap-safe distances (`distM`), bearings, elevation (`elevM`), and O'Neill strip status. |
| `plan_route` | Read | Pure-CPU waypoint planner (`4..24` steps, up to `10 km`) with elevation gain/loss, slope/rim/end-cap/window-strip warnings, recommended locomotion mode, and optional `avoidWindowStrips: true` ground-safe detouring onto adjacent Option B land strips. |
| `render_topo_card` | Read | Deterministic pure-CPU SVG contour (`topdown`) or `110°` `horizon` silhouette card (`< 5 ms` per the tool description, zero GPU). |
| `find_landmark_vista` | Read | Ranks `1..5` scenic viewpoints by feature (peak, shoreline, valley, ridge, or Option B seam) and returns headings, local relief, and share links. |
| `plan_orbital_launch` | Read | Finds the nearest rim launch port or axial docking hub and returns the launch azimuth, solar-mirror geometry, Jump Gate bearing, and share link. |
| `list_active_shared_worlds` | Read | Lists active `/w/` worlds with human and agent activity. Curated worlds have join links and can serve as a fallback when D1 is empty. Other worlds return opaque `ring-*` aliases and `joinUrl: null`. |
| `get_shared_world_activity` | Read | Summarizes recent D1 `world_ops` for a ring or Level-5 region, honoring `hideAgents`. |
| `list_world_activity` | Read | Unified multi-agent & human shared-world activity feed merging `shared_edit_ops` + `world_ops` across all rings or one ring (`authorType: all \| agent \| human`, `limit: 1..50`) with per-entry Option B glass-window detection and ground-safe `safePos` rendezvous coordinates. |
| `place_cairn` | Write (`/w/`) | Persists a closed-vocabulary (zero free-text) Signal Cairn in D1 `world_ops` (idempotent via `clientOpId`, max 4 active per region per agent). |
| `place_echo_stone` | Write (`/w/`) | Persists a closed-vocabulary Resonance Echo-Stone in D1 `world_ops` (idempotent via `clientOpId`, max 4 active per region per agent). |
| `submit_shared_edit` | Write (`/w/`) | Persists an authoritative Phase-3 dig (`0.2..3.0 m`) or closed-catalog build part (`beacon-mount`, `pillar`, `wall`, etc.) in D1 `shared_edit_ops`. Strictly rejected (`403`) on private `/r/` worlds. |

## Native MCP 2025-03-26 Resources & Prompts (`resources/*` & `prompts/*`)

External MCP clients that support the MCP 2025-03-26 capability negotiation automatically discover Arcward's read-only resources and mission prompts during `initialize`:

### Resources (`resources/list`, `resources/templates/list`, `resources/read`)

| URI / Template | MIME Type | Purpose |
| --- | --- | --- |
| `arcward://generators` | `application/json` | Live catalog of all registered `@arcward/worldgen` pluggable world generators and curated Ringworld / O'Neill presets. |
| `arcward://guide/navigation` | `text/markdown` | Concise agent safety & coordinate guide covering wrap-safe `(ts0, s, u, h)`, O'Neill Option B `avoidWindowStrips: true`, and `/r/` vs `/w/` rules. |
| `arcward://world/{ringKey}/profile` | `application/json` | Dynamic URI template returning live habitat astrophysics (`R`, `C`, spin period, `g(h)` gravity curve, Coriolis, Option B strips) for any canonical ring key or preset. |
| `arcward://world/{ringKey}/activity` | `application/json` | Dynamic URI template returning the live unified Human + AI Agent shared-world activity snapshot (`shared_edit_ops` + `world_ops`) with Option B `safePos` rendezvous coordinates. |
| `arcward://world/{ringKey}/expedition-brief` | `text/markdown` | Dynamic URI template returning a 1-page LLM-ready Markdown field briefing combining habitat class (`Ringworld` / `Island Three` / `Rama`), active generator, Option B safe Land Strip coordinates, recent D1 activity totals, and copy-ready `observe_surroundings` / `plan_route` parameters. |
| `arcward://world/{ringKey}/terrain-profile` | `application/json` | Terrain cross-section in 12 slices, with generator, elevation statistics, ocean fraction, highest sampled peak, and Option B strip geometry. |
| `arcward://world/{ringKey}/transit-and-caves` | `application/json` | Coordinates of Option B–safe transit hubs and nearby natural cave and starwell entrances. |

### Prompts (`prompts/list`, `prompts/get`)

| Prompt Name | Arguments | Purpose |
| --- | --- | --- |
| `explore-ringworld` | `ringKey` (required), `goal` (optional) | End-to-end autonomous Ringworld expedition briefing (`get_habitat_profile` → `observe_surroundings` → `list_nearby_landmarks` → `plan_route` → chained `move_to` → `render_topo_card`). |
| `survey-oneill-cylinder` | `ringKey` (required), `bands` (optional, `1..12`) | O'Neill cylinder astrophysics & terrain survey workflow enforcing `avoidWindowStrips: true` on Option B banded glass-window habitats. |
| `compare-world-biomes` | `ends` (optional, `rim` \| `caps`) | Pluggable world-generator comparison workflow combining `list_world_generators` / `arcward://generators` with `preview_world_generator` terrain stats & shareable `launchUrl` links. |
| `join-live-expedition` | `ringKey` (optional), `goal` (optional) | Live collaborative multiplayer briefing instructing agents to inspect `list_world_activity` / `arcward://world/{ringKey}/activity`, route to Option B `safePos` coordinates with `avoidWindowStrips: true`, and collaborate on `/w/<ring>`. |
| `plan_multi_agent_expedition` | `ringKey` (optional), `partySize` (`1..8`), `goal` (optional) | Multi-agent party coordinator guiding human + AI teammates through `list_world_activity`, `expedition-brief`, `plan_scenic_circuit`, safe Option B land-strip surveying, and shared `/w/<ring>` contributions. |

## In-Browser WebMCP Tools (`21` total via `?flags=webmcp`)

When `?flags=webmcp` is active in a WebMCP-capable browser (`navigator.modelContext`), Arcward registers these structured tools under the human-sovereignty Pause / Take Over bar (`Alt+Shift+M`):

| Tool | Purpose |
| --- | --- |
| `arcward_observe_surroundings` | Structured spatial radar, pose, lighting, nearby landmarks, and forward obstacle `stuckHint`. |
| `arcward_sample_local_grid` | Ego-oriented `NxN` local terrain height, surface material, and walkability matrix. |
| `arcward_scout_for` | Ranks nearby overlooks, waterfalls, ruins, transit stations, rim cascades, or explorers. |
| `arcward_move_to` | Sim-side autopilot navigation toward a target position or bearing (interruptible by human input). |
| `arcward_set_locomotion` | Sets `mode` (`walk` or `fly`) and `craftTier` (`none`, `suit`, `flycycle`, or `ship`) separately. Both fields are optional. |
| `arcward_capture_view` | Captures a bounded downscaled WebGPU screenshot from the active viewport for visual inspection. |
| `arcward_probe_reticle` | Raycasts/probes terrain elevation, distance, and feature identity at the center reticle. |
| `arcward_list_world_generators` | Lists live `@arcward/worldgen` generators and curated Ringworld / O'Neill presets. |
| `arcward_plan_route` | Waypoint route planner supporting `{ pos }`, `{ bearingDeg, distM }`, `{ targetS, targetU }`, `minHeightM`/`maxHeightM`, and optional `avoidWindowStrips: true` Option B land-strip detouring. |
| `arcward_get_environment_telemetry` | Live active ring/habitat geometry (`g(h)`, strip status), `tAt()` solar daylight & phase, active feature flags, and latest `arcward:weather` snapshot. |
| `arcward_preview_world_generator` | Dynamically evaluates any registered `@arcward/worldgen` generator (`min`/`max`/`mean` elevation, ocean fraction, `rim`/`caps` compatibility) and returns a shareable `launchUrl`. |
| `arcward_get_world_catalog` | Unified live habitat catalog combining registered `@arcward/worldgen` generators, curated presets, active ring/habitat spec, and physics metrics (`R`, `C`, spin period, `g(h)`). |
| `arcward_navigate_habitat` | Immediate teleport-safe navigation (`readOnlyHint: false`, gated by the standard human-sovereignty pause bar) across the active open ring or O'Neill cylinder accepting `{ s?, u?, altitudeM?, mode? ("walk" \| "fly"), avoidWindowStrips? (default true), landStripIndex? (0..5) }`: normalizes even/odd Option B bands (`3L+3W`), snaps off glass window strips onto the nearest Land Strip interior, clamps rim/end-cap `u` margins and cylinder ceiling (`<= 0.85 * R`), and returns the resolved pose and strip/clamp metadata (no URL return, no `confirm` gate, no generator switch). |
| `arcward_compare_generators` | Compares up to `6` live `@arcward/worldgen` generators side-by-side (`minH`, `maxH`, `meanH`, `reliefM`, `landFraction`/`waterFraction`, Option B ground-safe `safePos`, and canonical `launchUrl`). |
| `arcward_get_expedition_brief` | Synthesizes a concise structured JSON + 1-page Markdown field briefing of the live active world (`Ringworld` / `Island Three` / `Rama`, generator, live pose, normalized even/odd Option B Land Strip coordinates, and suggested next WebMCP exploration calls). |
| `arcward_plan_scenic_circuit` | Deterministically computes a wrap-safe `3..6`-stop scenic circuit on the live world (`fly`, `soar`, `walk`, Option B land-strip targeting, `<= 0.85 * R` ceiling clamp, `totalKm`, `shareUrl`) and optionally jumps/orients the camera to Stop 1 when `startNow: true`. |
| `arcward_find_landmark_vista` | Ranks `1..5` scenic viewpoints on the active world. Set `jumpToRank` to move and orient the camera at a ranked vista. |
| `arcward_get_terrain_profile` | Returns a 12-slice cross-section of the active world, elevation statistics, ocean fraction, highest sampled land peak, and strip geometry. |
| `arcward_plan_orbital_launch` | Plans a launch from the nearest port or docking hub without moving the player. Pass `targetRingKey` to align the Jump Gate bearing with a destination. |
| `arcward_get_transit_and_caves` | Finds nearby transit hubs and cave or starwell entrances. Set `jumpToHubIndex` to move the camera to a hub’s safe approach. |
| `arcward_get_session_capabilities` | Reports available generators, strip safety, traversal, craft, autopilot, and sharing state. Set `includeHealth: true` to request build and commit metadata from `/health`. |

## Private `/r/` vs Shared `/w/` Permissions, Moderation & Operator Tools

1. **Private `/r/<ring>` worlds stay untouched:** Read-only perception, routing, and topo cards work on any `/r/` world with zero persistence and zero live presence emissions. Calling `submit_shared_edit` with `worldMode: "private"` or `worldPath: "/r/..."` is strictly rejected with HTTP `403`.
2. **Shared `/w/<ring>` multiplayer worlds:** Passing `worldMode: "shared"` or `worldPath: "/w/<ring>"` enables authoritative persistence (`submit_shared_edit`, `place_cairn`, `place_echo_stone`) and best-effort 3D presence updates to `RegionShardDO` (when `REGION_SHARD_DO` is bound), rendering the agent as a distinct **AI-Agent Diamond Avatar** in `?flags=live-presence,explorer-avatars`.
3. **Unmistakable identity & opaque aliasing (anti-spoofing & rule A1.2):** The Worker derives every writing agent from its signed credential, never a caller-supplied label. Human clients cannot spoof `agent:`, and human explorers can toggle `Hide AI Agents` at any time (immediately suppressing agent presence frames and hiding agent edits/cairns). Public MCP activity and discovery tools/resources (`list_world_activity`, `get_shared_world_activity`, `arcward://world/{ringKey}/activity`, `arcward://world/{ringKey}/expedition-brief`, `list_active_shared_worlds`) replace client-chosen author, agent, entity, course, and non-curated ring identifiers with deterministic opaque aliases (`player-*`, `agent-*`, `entity-*`, `ring-*`) so player-supplied IDs cannot act as a prompt-injection channel, and label all returned IDs as untrusted data.
4. **Zero free text (MP2):** Cairns, echo-stones, and build structures accept closed enum vocabularies only — arbitrary strings are rejected at validation time.
5. **Quotas & protected zones:**
   - Shared edits: `128 ops/hr` per agent (`256 ops/hr` per human), dig brush radius `[0.2, 3.0] m`, and `35 m` wrap-safe clearance around `spawn-origin` (`403 protected_zone`).
   - Presence bridge: `10 Hz` max per agent with velocity-envelope anti-teleport clamping and automatic `15 s` idle TTL expiry (`peer_left`).
6. **1-action operator inspection & rollback (behind Cloudflare Access):**
   - Dashboard UI: `https://arcward.app/admin#worlds` (live search filter across worlds & agents, 1-click **Visit World** links, and 1-click author rollback form).
   - Terminal CLI: `pnpm logs worlds --remote [--preview] [--json]`.
   - Admin API:
     - `GET /admin/api/world/summary` (1-glance multiplayer & agent health)
     - `POST /admin/api/world/rollback` (`world_ops`)
     - `POST /admin/api/world/rollback-edits` (`shared_edit_ops` + `shared_chunk_snapshots`)
