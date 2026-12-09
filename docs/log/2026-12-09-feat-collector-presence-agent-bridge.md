# 2026-12-09 — Headless MCP -> `RegionShardDO` 3D Presence Bridge

**Tool / model:** Antigravity (`gemini-4-neon`, swarm worker `contracts`)
**Branch:** `antigravity/feat-collector-presence-agent-bridge`

## What I did
Built the internal 3D presence bridge connecting external headless MCP agents to `RegionShardDO` (`apps/collector/src/presence-do/`) so remote AI agents appear physically as 3D AI-Agent Diamond Avatars alongside humans in `/w/<ring>`:

1. **`apps/collector/src/presence-do/agent-bridge.ts` (new):**
   - `validateHeadlessAgentPoseInput`: validates `agent:<provider>:<slug>` identity (anti-spoofing, rejects human IDs / `actorKind: 'human'`), `form: 'explorer' | 'flycycle' | 'ship'` (mapping cleanly to `walk` / `flycycle` / `ship` `PoseMode`), optional `mode`/`emote`/`simTick`, and finite `(pos, yawRad, pitchRad, velS/U/H)`.
   - `ringPosToShardRegion`: converts canonical `RingPos` into wrap-safe Level-5 (`2,048 m`) `(rs, ru, sRegionM, uRegionM)`.
   - `pushAgentPoseToShard`: typed RPC helper posting validated headless agent poses to `POST /internal/agent-pose`.
   - Constants: `HEADLESS_AGENT_TTL_MS = 15_000`, `HEADLESS_AGENT_MAX_HZ = 10` (`100 ms` minimum interval), `HEADLESS_AGENT_MAX_BODY_BYTES = 4_096`.
2. **`apps/collector/src/presence-do/region-shard-do.ts`:**
   - Added `POST /internal/agent-pose` & `POST /internal/agent-leave` HTTP handlers in `fetch()`, plus direct `pushAgentPose()`, `removeVirtualAgent()`, `sweepExpiredAgents()`, `getVirtualAgentCount()`, and Cloudflare DO `alarm()` handler.
   - Enforces `10 Hz` per-agent rate limit (`429` `rate_limited`), collision-free `u16` entity IDs shared with attached WebSockets (`MAX_SHARD_ACTORS = 256`), velocity-envelope anti-teleport clamp (`clampPoseVelocityEnvelope`), exact 44-byte little-endian binary pose packet encoding (`encodePosePacket`), and MP3 3-tier interest-management broadcast to all non-`hideAgents` viewers.
   - Human sovereignty live toggle: when a viewer sends `set_hide_agents: true`, immediately suppresses future agent frames AND emits `{ type: 'peer_left', entityId }` for every active WebSocket and virtual headless agent so 3D AI avatars disappear immediately; clears throttle timers on `set_hide_agents: false`.
   - Automatic `15 s` idle TTL expiry via DO `alarm()` (and lazy sweep on `getStatus`/`fetch`/`webSocketMessage`), broadcasting `{ type: 'peer_left', entityId }` to visible viewers so ghost avatars never linger.
3. **`apps/collector/src/presence-do/agent-bridge.test.ts` (new):**
   - Unit + DO tests covering validation/anti-spoofing, wrap-safe Level-5 coordinates, exact 44-byte binary packet delivery to human WS viewers, `10 Hz` rate limiting, live `set_hide_agents: true/false` suppression + immediate `peer_left`, `15 s` TTL `alarm()` sweep, explicit `/internal/agent-leave`, velocity-envelope clamping, and HTTP method/media-type/size guards.

## Verification
- `node tools/check/src/cli.ts`: **PASS** (all 14 checks)
- `pnpm exec biome check apps/collector/src/presence-do/`: **PASS** (7 files, 0 issues)
- `pnpm --filter @arcward/collector exec tsc --noEmit -p tsconfig.json`: **PASS** (0 errors)
- `pnpm --filter @arcward/collector exec vitest run src/presence-do/`: **2/2 files, 12/12 tests PASS** (`211 ms`)
- Full `pnpm --filter @arcward/collector test`: **20/20 files, 192/192 tests PASS** (`5.12 s`, including live `workerd` + D1 suites).
