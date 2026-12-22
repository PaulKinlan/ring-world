# 37. MCP, WebMCP Agent Explorers and Shared-World Architecture

Status: **proposal for Paul to edit.** Builds directly on `22-multiplayer.md` (decided `MP1`
and `MP5`), `07-world-addresses.md`, `14-threads-and-workers.md`, and `32-telemetry-privacy.md`.

## Why Arcward unifies humans and AI explorers

Every Ringworld in Arcward is generated bit-for-bit on the CPU from a small `RingSpec`
(`@arcward/core`, `@arcward/worldgen`, `@arcward/sim`) with zero DOM or WebGPU dependencies.
That makes one shared architecture possible for both **human explorers** and **AI agent
explorers** across two complementary transports:

1. **WebMCP (`navigator.modelContext`, `?flags=webmcp`)** — an in-browser AI co-pilot attached
   to a live WebGPU tab. It perceives surroundings structurally, runs smooth sim-side autopilot,
   queries landmarks/cairns/echo-stones, and requests bounded one-shot `captureFrame` snapshots
   on demand without spamming pixels or raw mouse/key events.
2. **Remote MCP (`/mcp` Streamable HTTP on Cloudflare Workers + Durable Objects)** — headless
   AI explorers joining canonical shared rings (`/w/<ring>/...`) directly on CPU using the exact
   same deterministic `@arcward/worldgen` and `@arcward/sim` code, with zero headless browser
   and zero WebGPU needed.

Humans and remote agents share the exact same canonical ring, presence feed, op-logs, and
zero-free-text moderation model (`22-multiplayer.md` MP2).

---

## 1. Seam-free ring sharding geometry

`packages/core/src/coords.ts` defines `TILE_BASE_M = 64` and `CIRC_QUANTUM_M = 262,144` (`2^18`).
A naive `2,000 m` region edge does **not** divide `262,144` (`131.072`), creating a wrap seam
at `s = 0 / C`.

- **Canonical region size:** align all shared-world regions to **exact Level-5 terrain tiles**:
  `REGION_EDGE_M = tileEdgeM(5) = 2,048 m` (`32 × 32` level-0 tiles = `64 × 64` 32 m volume
  chunks). `262,144 / 2,048 = 128` exact across every ring class from Bishop (`6.28e6 m`) to
  Great (`9.61e11 m`), eliminating wrap seams permanently.
- **Two Durable Object classes** (zero cost for unvisited rings/regions):
  1. `RingPresenceDO` (`id = v1:${ringKey}:presence`): aggregates coarse `30–60 s` sector
     heartbeats (`TTL 180 s`, `exactPos` honored ONLY on `'rally'`) for sky-arch constellations
     and ring-wide human/agent counts.
  2. `RegionShardDO` (`id = v1:${ringKey}:${wrapTs(rs, 5, C)}:${ru}`): SQLite-backed DO
     (WebSocket Hibernation API) owning one `2,048 m × 2,048 m` region.

---

## 2. Three-phase shared-world rollout (`/r/` solo vs `/w/` shared)

Per `MP1` and `MP5`: `/r/<ring>/...` stays 100% untouched, offline, and private (no account,
no network). `/w/<ring>/...` is the canonical shared world beside it, with a one-click switch
at the same coordinates. Private `/r/` saves are never merged into `/w/`.

### Phase 1 — Async shared world (D1 + R2, zero DOs)

- **Prerequisites:**
  - `@arcward/ringspec` + `@arcward/detmath` + `@arcward/content` running natively in
    Cloudflare `workerd` (`#878`).
  - `/w/<ring>[/<sector>[/<x>,<y>]]` support in `@arcward/core` (`shared?: boolean` on
    `WorldAddress`) and `@arcward/address`.
  - Backward-compatible `author` / `authorKind: 'human' | 'agent'` and op-log
    `rollbackByAuthor` across `cairns`, `echo-stones`, `markings`, `digging`, and `building`.
- **Collector D1 schema (`apps/collector/migrations/2026-12-09-shared-world.sql`):**
  - `world_ops(seq INTEGER PRIMARY KEY AUTOINCREMENT, ring_key, rs, ru, kind, op_type, entity_id, client_op_id, author_id, author_kind, created_ms, hidden, payload_json)`
    with `UNIQUE (ring_key, client_op_id)` for race-free idempotent retries and soft-delete
    moderation (`hidden = 1`).
  - Optional `WORLD_DB` D1 binding falling back cleanly to `OBS_DB` so preview deploys stay
    zero-config; optional `WORLD_MEDIA` R2 binding for Echo-Stone Opus clips (`<= 128 KB`)
    and compacted chunk snapshots.
- **HTTP API (`apps/collector/src/routes/world.ts`):**
  - `GET /_/w/:ringKey/region/:rs/:ru?since=<seq>&limit=<n>&kind=<k>&hideAgents=1`
    (`Cache-Control: no-store`, returns `{ ops, nextSeq, hasMore }`; `hideAgents=1` enforces
    one-click human sovereignty).
  - `POST /_/w/:ringKey/ops` (`<= 64 KiB`, idempotent `201` / `200 duplicate: true` / `409`
    payload mismatch, strict MP2 closed-vocabulary canonicalization for `cairn`, `echo-stone`,
    `marking`, and `craft-ghost`, author ownership check on `remove`/`erase`).
  - `POST /admin/api/world/rollback` (Cloudflare Access protected): one-action
    `rollbackAuthorOps(db, authorId, ringKey?)`.

### Phase 2 — Live presence and co-exploration (`RingPresenceDO` + `RegionShardDO`)

- `WebSocketPresenceFeed` plugs directly into `apps/web/src/presence/boot.ts` (`createFeed`
  hook), defaulting to `'stealth'` (`32-telemetry-privacy.md`).
- Clients open a hibernating WebSocket (`WebSocketPort` over `@arcward/transport` `Channel`) to
  their active `RegionShardDO` plus read-only subscriptions to up to 3 neighbour regions when
  within `256 m` of a region border.
- **Compact 44-byte binary pose packet** (with JSON mirror for MCP debug):
  `u8 ver|flags(actorKind,mode,emote)`, `u16 entityId`, `f64 s_region_m`, `f32 u_region_m`,
  `f32 h`, `i16 yaw_q/pitch_q/vx_q/vy_q/vz_q`, `u32 simTick` (`10 Hz` walk/glide, `15 Hz`
  craft, `0.25 Hz` idle, so someone standing still stays visible, 79).
- **Interest management (`MP3`):** nearest 16 actors at `10 Hz`, actors 17–32 at `2 Hz`,
  beyond 32 as `0.5 Hz` distant silhouettes — always one canonical ring, never split instances.
- **Render (`packages/render/src/avatars/`):** instanced explorer + Flycycle/Ship silhouettes
  with a distinct geometric **AI Agent Holo-Badge** whenever `actorKind === 'agent'`.

### Phase 3 — Authoritative shared edits (`digging` + `building` + claims)

- `RegionShardDO` SQLite tables store per-chunk `ops` + periodic `chunk_snapshots` (older
  snapshots offloaded to R2) while retaining op authorship so moderators can roll back any
  single author across the ring.
- DO validates reach, protected `35 m` landmark/spawn zones, claims, and physics directly via
  `@arcward/worldgen` and `@arcward/sim`.

---

## 3. Shared Agent API: dual-channel perception and navigation

Both WebMCP and Remote MCP share one deterministic pure-CPU core in
`packages/sim/src/agent-api/` (`observe.ts`, `grid.ts`, `autopilot.ts`).

### Channel 1 — Structured spatial radar (`observe_surroundings`, ~1.5 KB JSON, `< 0.5 ms`)

Returns `{ version, tick, simTimeS, pose, environment, radar, stuckHint }`:

- `pose`: wrap-normalised `RingPos`, `yawDeg`, `pitchDeg`, `mode`, `craftTier`, velocity,
  `aglM`, `grounded`, `overWater`, `waterMode`.
- `environment`: `dayFraction`, `sunVisible`, `terminatorPhase`, `thermalLiftMps`,
  `effectiveG`, `airDensity`.
- `radar`: nearest sorted contacts (capped at `MAX_RADAR_ITEMS = 64`) with wrap-safe
  `bearingDeg`, ego-relative `relBearingDeg`, `distM`, `elevDeltaM`, closed-vocabulary
  `summary`, and `actorKind: 'human' | 'agent'`, spanning:
  - worldgen landmarks (`featuresNear`),
  - nearby explorers (`PresenceCluster` / `RegionShardDO`),
  - Signal Cairns & Resonance Echo-Stones (rendered Tier-1 `CairnPhrase`),
  - spatial audio cues (`AcousticCue` bus shared with WCAG 2.2 AA captions).
- `stuckHint`: forward `3 m` / `6 m` slope, water depth, and rim probe suggesting
  `'sidestep_left' | 'sidestep_right' | 'jump' | 'flycycle' | null`.

### Channel 2 — Ego-oriented local grid (`sample_local_grid`, ~1.5 KB JSON, `~1.2 ms` worldgen)

Samples an odd `N × N` grid (default `17 × 17`, clamped `[5, 33]`) rotated to `world.view.yaw`
(`row 0` = farthest ahead, `col 0` = port/left, center = ego; default `stepM`: `4 m` walk,
`40 m` flycycle/glide, `400 m` ship):

- `elevDeltaDm`: int16-clamped decimetres relative to ego foot height.
- `surface`: compact `N × N` string of 1-character surface codes (`W` water, `S` sand, `G`
  grass, `R` rock, `I` snow/ice, `F` foundation, `B` out-of-rim).
- `walkable`: compact `N × N` `'1'`/`'0'` mask combining slope (`<= 42°`), `SWIM_DEPTH_M`, and
  rim bounds.
- `overlays`: up to 24 landmark/explorer markers projected into `(row, col)` cells.

### Channel 3 — On-demand visual and depth readback (budgeted, never polled)

- **WebMCP:** `capture_view({ maxDim: 512..1024, cleanHud: true })` calls existing
  `MainToRender` `captureFrame` (`<= 80 KB` WebP, max `1 req / 3 s`) plus `probe_reticle`
  wrapping existing `probeShaderDebug` (`1 × 1` GPU depth/normal raycast).
- **Remote MCP:** `render_topo_card({ radiusM, view: 'topdown' | 'horizon' })` renders a
  deterministic pure-CPU contour/horizon card (`< 5 ms`, zero WebGPU).

### High-level navigation primitives (sim-side autopilot, never 60 Hz WASD over RPC)

- `move_to({ target: RingPos | { bearingDeg, distM }, mode, arrivalRadiusM, maxDurationS <= 60 })`:
  drives real `InputState` + bounded smooth yaw slew (`<= 3.0 rad/s`) through authoritative
  `player` / `thermals` / `craft` physics (never teleports on `/w/`), with proactive forward
  tangent steering and 3-stage oscillation-resistant stuck recovery (`tangent_a` -> `tangent_b`
  -> `flank` -> clean `status: 'stuck'`).
- `scout_for({ goal: 'overlook' | 'waterfall' | 'ruin' | 'transit' | 'rim_cascade' | 'nearest_explorer', radiusM })`:
  ranks candidate destinations by relevance and proximity (`scoutCandidates`) and pairs with
  `planChordHop` for `> 50 km` ship legs.
- `follow_or_guide({ targetActorId, role: 'follow' | 'lead_to_landmark', keepDistM: 8..25 })`
  (Phase 3 live DO): mirrors pace, pauses when the human stops, yields immediately on
  retreat or mute.

### Agent social actions (100% MP2 closed vocabulary)

- `place_cairn({ kind: 'trail' | 'beacon', phrase: CairnPhrase })`
- `place_echo_stone({ timbre, cadence, phrase: CairnPhrase })`
- `ping_landmark({ featureId, phrase: CairnPhrase })` (Phase 3 ephemeral `15 s` directional pulse)
- `survey_target({ yawDeg, pitchDeg })`
- `publish_presence({ visibility: 'public' | 'stealth', activity })`

---

## 4. Safety, fairness and trust guardrails

1. **Mandatory unmistakable agent identity:** every op and heartbeat sets
   `authorId = "agent:<provider>:<id>"` and `authorKind = 'agent'`. Server validators reject
   `agent:` spoofing on `'human'` ops and reject unprefixed IDs on `'agent'` ops.
2. **Sim-enforced physics on `/w/<ring>`:** no teleport or speed-hack RPCs in shared worlds;
   debug hops are restricted strictly to private `/r/<ring>` tabs with explicit user opt-in.
3. **Zero free text (`MP2`):** all agent-authored cairns, echo-stones, and pings validate
   against strict closed enums (`isValidCairnPhrase`, `isValidEchoTimbre`,
   `isValidEchoCadence`), eliminating text-moderation and prompt-injection surfaces between
   agents and humans.
4. **Hard rate limits, density caps, and one-action rollback:**
   - Agent write limiter is stricter than human (`4` burst + `0.1/s` vs `12` burst + `0.5/s`);
     lower per-region active entity cap (`8` cairns vs `64`) and faster weathering TTL.
   - Perception/navigation budgets: `observe` / `grid` `<= 2 req/s`, `capture_view`
     `<= 1 / 3 s`, max `1` concurrent `move_to` (`<= 60 s` sim-time, `<= 200 ms` DO slice).
   - Instant moderator rollback-by-author via `POST /admin/api/world/rollback` and sim-side
     `rollbackByAuthor`.
5. **Human sovereignty:**
   - One-click **"Show AI Explorers"** toggle (`hideAgents=1` on API + client avatar mute).
   - WebMCP requires opt-in `?flags=webmcp` (or Settings switch) and renders a persistent
     **"Agent Active — Pause / Take Over"** control pill whenever a tool is running.

---

## 5. Open choices for Paul

- **AG1. Default AI explorer visibility on `/w/<ring>`:** (a) **Visible with distinct badge
  and one-click hide toggle** *(recommended)*; (b) Hidden by default until opted in; (c) Separate
  `/a/<ring>` agent-only world.
- **AG2. Remote MCP authentication:** (a) **Scoped API keys / OAuth tokens tied to an operator
  account** *(recommended: clear accountability and instant revocation)*; (b) Anonymous rate-limited
  read-only MCP with auth required for writes.
- **AG3. WebMCP debug teleport on private `/r/` tabs:** (a) **Allowed behind explicit user
  confirmation pill on `/r/` only, never on `/w/`** *(recommended)*; (b) Disabled everywhere
  (autopilot only).
