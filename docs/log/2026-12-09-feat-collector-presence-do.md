# 2026-12-09 — Multiplayer Phase-2 Durable Object Shards (`RingPresenceDO` & `RegionShardDO`)

- **Tool / Model:** Antigravity (`gemini-4-neon`)
- **Branch:** `antigravity/feat-collector-presence-do`

## What changed

Implemented the pure Cloudflare Hibernating-WebSocket Durable Object shard classes (`docs/design/37-mcp-webmcp-and-shared-worlds.md`, `#3046`) strictly inside `apps/collector/src/presence-do/**` (zero `wrangler.jsonc`, `router.ts`, `core`, or lockfile edits — 100% file-disjoint from Remote MCP PR #2448):

1. **Contracts & Addressing (`apps/collector/src/presence-do/types.ts`):**
   - Canonical seam-free ID builders `ringPresenceDoId()` (`v1:<ringKey>:presence`) and `regionShardDoId()` (`v1:<ringKey>:<wrappedRs>:<ru>` at exact Level-5 `2,048 m` tile boundaries).
   - Closed enums (`PresenceVisibility`, `PresenceActivity`, `PresenceActorKind`, `PoseMode`, `PoseEmote`), strict `agent:<provider>:<slug>` anti-spoofing validator (`validatePresenceAuthor`), and structural Hibernation DO/WebSocket interfaces.
2. **44-Byte Binary Pose Codec, Velocity Clamp & MP3 Interest Tiers (`apps/collector/src/presence-do/codec.ts`):**
   - Wire-compatible exact 44-byte little-endian binary pose codec (`encodePosePacket` / `decodePosePacket`, `POSE_PACKET_BYTES = 44`, `POSE_PACKET_VERSION = 1`) with NaN/Inf/bounds validation.
   - `clampPoseVelocityEnvelope()` clamping impossible speed/teleport spikes per locomotion mode (`walk`, `swim`, `glide`, `flycycle`, `fly`, `ship`).
   - `selectInterestTiers()` enforcing MP3 3-tier interest management (`16` nearest @ `10 Hz` / `100 ms`, `17..32` @ `2 Hz` / `500 ms`, `>32` @ `0.5 Hz` / `2,000 ms`) with `hideAgents` filtering.
3. **`RingPresenceDO` (`apps/collector/src/presence-do/ring-presence-do.ts`):**
   - Coarse `30–60 s` sector heartbeat aggregator with `TTL = 180 s` (`alarm()` expiry pruning), privacy-first `'stealth'` default, `exactPos` strictly stripped unless `visibility === 'rally'`, `agent:` anti-spoofing, per-author rate limiting, `DELETE /heartbeat`, and `GET /constellations?hideAgents=1`.
4. **`RegionShardDO` (`apps/collector/src/presence-do/region-shard-do.ts`):**
   - Hibernating-WebSocket shard (`acceptWebSocket`, `serializeAttachment`/`deserializeAttachment`, `webSocketMessage`, `webSocketClose`, `webSocketError`) supporting `GET /status`, `readOnly` neighbor-region subscriptions, authoritative `entityId`/`actorKind` stamping, velocity-envelope clamping, live `set_hide_agents` control toggling, MP3 3-tier cadence gating, and per-actor sliding 1-second rate buckets (`<= 20/s` ok, `21..40/s` warn + drop, `> 40/s` kick `1008`).
5. **Tests (`apps/collector/src/presence-do/presence-do.test.ts`):**
   - Unit + multi-peer simulation tests covering seam-free Level-5 DO IDs, 44-byte binary round-trip + invalid-frame rejection, velocity clamp, `RingPresenceDO` stealth/rally/TTL/`hideAgents`, and `RegionShardDO` hibernation wake, anti-spoof, `readOnly`, 36-peer MP3 3-tier cadence, and `20/s` warn / `>40/s` kick.

## Verification

- `node tools/check/src/cli.ts`: PASS (all 14 checks)
- `pnpm exec biome check apps/collector/src/presence-do`: PASS (`5` files, `0` issues)
- `pnpm --filter @arcward/collector exec tsc --noEmit -p tsconfig.json`: PASS (`0` errors)
- `pnpm --filter @arcward/collector exec vitest run src/presence-do/presence-do.test.ts`: PASS (`1/1` file, `6/6` tests, `26 ms`)
