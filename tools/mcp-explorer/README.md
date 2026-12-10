# Arcward Remote MCP Explorer CLI (`tools/mcp-explorer`)

Zero-dependency TypeScript CLI and typed client for exploring Arcward Ringworlds and O'Neill cylinders through the Remote Headless MCP server (`POST /mcp`, `GET /mcp`). Runs natively on Node 22+ with zero third-party packages.

## Quick Start

### 1. Compare available world generators & habitat presets

```bash
node tools/mcp-explorer/src/cli.ts compare-generators --url https://arcward.app/mcp
```

JSON output for external AI agents and automation scripts:

```bash
node tools/mcp-explorer/src/cli.ts compare-generators --url https://arcward.app/mcp --json
```

### 2. Inspect Ringworld / O'Neill astrophysics (`habitat-profile`)

```bash
node tools/mcp-explorer/src/cli.ts habitat-profile \
  --url https://arcward.app/mcp \
  --ring island-three-banded \
  --ends caps \
  --bands 6
```

### 3. Preview any pluggable world generator (`preview-generator`)

```bash
node tools/mcp-explorer/src/cli.ts preview-generator \
  --url https://arcward.app/mcp \
  --generator oneill-banded-v1 \
  --seed island-three-demo \
  --ends caps \
  --bands 6
```

### 4. Inspect native MCP 2025-03-26 resources (`resources`)

List static resources (`resources/list`) and URI templates (`resources/templates/list`), or read any `arcward://` URI (`resources/read`):

```bash
node tools/mcp-explorer/src/cli.ts resources --url https://arcward.app/mcp
node tools/mcp-explorer/src/cli.ts resources --url https://arcward.app/mcp --read arcward://guide/navigation
node tools/mcp-explorer/src/cli.ts resources --url https://arcward.app/mcp --read arcward://world/island-three-banded/profile --json
```

### 5. List & render native MCP mission prompts (`prompts`)

List server prompts (`prompts/list`) or render a mission briefing (`prompts/get`):

```bash
node tools/mcp-explorer/src/cli.ts prompts --url https://arcward.app/mcp
node tools/mcp-explorer/src/cli.ts prompts --url https://arcward.app/mcp --get explore-ringworld --ring amber-hollow --goal overlook
node tools/mcp-explorer/src/cli.ts prompts --url https://arcward.app/mcp --get survey-oneill-cylinder --ring island-three-banded --bands 6
node tools/mcp-explorer/src/cli.ts prompts --url https://arcward.app/mcp --get compare-world-biomes --ends caps --json
node tools/mcp-explorer/src/cli.ts prompts --url https://arcward.app/mcp --get join-live-expedition --ring island-three-banded
```

### 6. Inspect live Human & AI Agent shared-world activity (`activity`)

Query Remote MCP v5 `list_world_activity` across all shared `/w/<ring>` worlds or a specific ring, filtering by `all | agent | human` and printing Option B ground-safe coordinates (`safePos`):

```bash
node tools/mcp-explorer/src/cli.ts activity --url https://arcward.app/mcp
node tools/mcp-explorer/src/cli.ts activity --url https://arcward.app/mcp --ring island-three-banded --author human --limit 10
node tools/mcp-explorer/src/cli.ts activity --url https://arcward.app/mcp --author agent --json
```

### 7. Plan a collaborative expedition toward active explorers (`join`)

Automatically discover the busiest shared world (or target `--ring`), fetch the `join-live-expedition` prompt + `list_world_activity` + `get_habitat_profile`, and call `plan_route` toward the newest community landmark's Option B `safePos`:

```bash
node tools/mcp-explorer/src/cli.ts join --url https://arcward.app/mcp
node tools/mcp-explorer/src/cli.ts join --url https://arcward.app/mcp --ring island-three-banded --goal ridge-survey --avoid-windows
node tools/mcp-explorer/src/cli.ts join --url https://arcward.app/mcp --ring amber-hollow --json
```

### 8. Fetch 1-page LLM-ready expedition field briefing (`brief`)

Read the Remote MCP v6 `arcward://world/{ringKey}/expedition-brief` resource template directly (Markdown or `--json`):

```bash
node tools/mcp-explorer/src/cli.ts brief --url https://arcward.app/mcp --ring island-three-banded
node tools/mcp-explorer/src/cli.ts brief --url https://arcward.app/mcp --ring amber-hollow --json
```

### 9. Compare up to 6 biomes in ONE round-trip (`compare-live`)

Invoke Remote MCP v6's 16th tool `compare_world_generators` to inspect relief, land/water fractions, Option B `safePos`, and launch URLs in a single call:

```bash
node tools/mcp-explorer/src/cli.ts compare-live --url https://arcward.app/mcp --ends rim
node tools/mcp-explorer/src/cli.ts compare-live --url https://arcward.app/mcp --generators oneill-banded-v1,alpine-fjord-v1,mesa-buttes-v1 --ring island-three-banded --ends caps --bands 6
node tools/mcp-explorer/src/cli.ts compare-live --url https://arcward.app/mcp --generators ring-v1,basalt-columns-v1 --json
```

### 10. Plan a wrap-safe scenic multi-waypoint circuit (`circuit`)

Invoke Remote MCP v7's 17th tool `plan_scenic_circuit` to build a deterministic `3..6`-stop aerial or walking circuit with Option B land-strip targeting, leg distances, and a shareable launch URL:

```bash
node tools/mcp-explorer/src/cli.ts circuit --url https://arcward.app/mcp --ring island-three-banded --generator oneill-banded-v1 --stops 6 --mode soar --ends caps --bands 6
node tools/mcp-explorer/src/cli.ts circuit --url https://arcward.app/mcp --ring amber-hollow --generator cloud-forest-v1 --stops 4 --mode fly --no-loop --json
```

### 11. Bootstrap a shared multi-agent party expedition (`party`)

Fetch live `list_world_activity` + Remote MCP v7's 5th prompt `plan_multi_agent_expedition` in 1 command to coordinate human + AI teammates:

```bash
node tools/mcp-explorer/src/cli.ts party --url https://arcward.app/mcp --ring island-three-banded --party-size 4 --goal aerial-survey
node tools/mcp-explorer/src/cli.ts party --url https://arcward.app/mcp --json
```

### 12. Discover top scenic landmark vistas (`vista`)

Invoke Remote MCP v8's 18th tool `find_landmark_vista` to deterministically sweep the heightfield for `peak`, `shoreline`, `valley`, `ridge`, or `option-b-seam` perches (Option B even `6` & odd `3` band-normalized to `3L+3W` Land Strips, `<= 0.85 * R` cylinder ceiling), and optionally `--jump [rank]` straight to that viewpoint via `observe_surroundings`:

```bash
node tools/mcp-explorer/src/cli.ts vista --url https://arcward.app/mcp --ring island-three-banded --feature option-b-seam --count 3 --ends caps --bands 6
node tools/mcp-explorer/src/cli.ts vista --url https://arcward.app/mcp --ring amber-hollow --feature peak --count 3 --jump 1
node tools/mcp-explorer/src/cli.ts vista --url https://arcward.app/mcp --ring island-three-banded --feature ridge --json
```

### 13. Inspect compact 12-slice geographic terrain profile (`profile`)

Read Remote MCP v8's 6th resource `arcward://world/{ringKey}/terrain-profile` for a compact terminal elevation summary, 12-slice ASCII elevation cross-section, highest land peak, Option B `3L+3W` strip geometry digest, and curated live render flags:

```bash
node tools/mcp-explorer/src/cli.ts profile --url https://arcward.app/mcp --ring island-three-banded
node tools/mcp-explorer/src/cli.ts profile --url https://arcward.app/mcp --ring amber-hollow --json
```

### 14. Plan an M6 orbital launch & Jump Gate bearing (`launch`)

Invoke Remote MCP v9's 19th tool `plan_orbital_launch` to locate the nearest Rim Launch Port or O'Neill Axial Docking Hub (`<= 0.85 * R`, Option B `3L+3W` Land-Strip safe), solar-mirror geometry, and Builders' Jump Gate bearing:

```bash
node tools/mcp-explorer/src/cli.ts launch --url https://arcward.app/mcp --ring island-three-banded --ends caps --bands 6 --target amber-hollow
node tools/mcp-explorer/src/cli.ts launch --url https://arcward.app/mcp --ring amber-hollow --json
```

### 15. Discover active `/w/` shared worlds (`worlds`)

Invoke Remote MCP v9's 20th tool `list_active_shared_worlds` for live multiplayer `/w/` worlds (or curated starter seeds) with canonical `/w/<ringKey>?flags=shared-edits,live-presence` join URLs:

```bash
node tools/mcp-explorer/src/cli.ts worlds --url https://arcward.app/mcp --limit 10
node tools/mcp-explorer/src/cli.ts worlds --url https://arcward.app/mcp --no-fallback --json
```

### 16. Inspect Option B–safe transit hubs & caves/starwells (`transit-caves`)

Read Remote MCP v9's 7th resource `arcward://world/{ringKey}/transit-and-caves` for Option B–safe transit stations and cave/starwell entrance coordinates:

```bash
node tools/mcp-explorer/src/cli.ts transit-caves --url https://arcward.app/mcp --ring island-three-banded
node tools/mcp-explorer/src/cli.ts transit-caves --url https://arcward.app/mcp --ring amber-hollow --json
```

### 17. Run an autonomous multi-step expedition journal

Explore an O'Neill Island Three banded cylinder (`3+3` land/window strips) with Option B ground-safe window-strip detouring (`--avoid-windows`) and print a Markdown Expedition Journal with elevation profile, biomes visited, landmarks reached, and an ASCII topographic mini-map:

```bash
node tools/mcp-explorer/src/cli.ts explore \
  --url https://arcward.app/mcp \
  --ring island-three-banded \
  --agent scout-1 \
  --steps 5 \
  --avoid-windows \
  --format md
```

Explore a shared world (`/w/amber-hollow`), leave a Phase-3 alloy beacon mount at the final overlook, and save a pure-CPU SVG horizon topo card:

```bash
node tools/mcp-explorer/src/cli.ts explore \
  --url https://arcward.app/mcp \
  --ring amber-hollow \
  --agent agent:cli:scout-1 \
  --steps 4 \
  --leave-beacon \
  --save-svg /tmp/amber-hollow-horizon.svg \
  --format text
```

Machine-readable JSON expedition output:

```bash
node tools/mcp-explorer/src/cli.ts explore \
  --url http://127.0.0.1:8787/mcp \
  --ring amber-hollow \
  --agent scout-1 \
  --steps 3 \
  --format json
```

## Environment Variables

- `ARCWARD_MCP_URL` — default MCP endpoint (defaults to `https://arcward.app/mcp`)
- `ARCWARD_AGENT_ID` — default agent identity (`agent:<provider>:<slug>` or short slug)
- `ARCWARD_MCP_TOKEN` — optional Bearer token sent as `Authorization: Bearer <token>`

## Running Tests

```bash
node --test tools/mcp-explorer/src/client.test.ts tools/mcp-explorer/src/expedition.test.ts tools/mcp-explorer/src/v4.test.ts tools/mcp-explorer/src/resources-prompts.test.ts tools/mcp-explorer/src/activity.test.ts tools/mcp-explorer/src/v6.test.ts tools/mcp-explorer/src/v7.test.ts tools/mcp-explorer/src/v8.test.ts tools/mcp-explorer/src/v9.test.ts
```
