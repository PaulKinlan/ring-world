# 2026-12-09 — Add Phase-2 Live Presence Web Client (`?flags=live-presence`)

- **Tool / Model:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Branch:** `antigravity/feat-web-live-presence`
- **Spec:** `docs/design/37-mcp-webmcp-and-shared-worlds.md` (Phase 2 — Live Presence & Co-Exploration)
- **Scope (6 new files strictly inside `apps/web/src/live-presence/**`, `apps/web/src/flags/live-presence.ts`, and log; zero `core`, `flag-hub`, `app.ts`, or lockfile edits; cold-boot-diet safe):**
  - `apps/web/src/live-presence/wire.ts` — exact 44-byte little-endian binary pose codec mirror (`POSE_PACKET_BYTES = 44`, `encodePosePacket`, `decodePosePacket`, `posePacketFromJson`), wrap-safe Level-5 `2,048 m` `ringPosToRegionLocal` / `posePacketToRingPos`, adaptive `poseSendRateHz` / `poseSendIntervalMs` (`10 Hz` walk / `15 Hz` craft / `0 Hz` idle), shard/presence WebSocket URL builders, and thin `openManagedSocket` adapter (`binaryType = 'arraybuffer'`, defensive `.slice()` binary queuing while `CONNECTING`, `64 KiB` cap).
  - `apps/web/src/live-presence/client.ts` — stateful `createLivePresenceClient` connecting canonical `/w/<ring>` tabs to `RingPresenceDO` + active Level-5 `(rs, ru)` `RegionShardDO` + up to 3 read-only border-neighbor shards (`< 256 m` border threshold, wrap-safe at `s = 0 / C`), enforcing strict `/r/` zero-network silence and `'stealth'` privacy default (`32-telemetry-privacy.md`), `hideAgents` AI-explorer filtering, stale peer pruning (`12 s`), and `ExplorerAvatarsPayload` emissions.
  - `apps/web/src/live-presence/boot.ts` — app controller (`attachLivePresence`) bridging live views, `onRingChange`, `EXPLORER_AVATARS_EVENT` (`arcward:explorer-avatars` for `ExplorerAvatarsPass` `#2435`), `LIVE_PRESENCE_EVENT`, and an accessible zero-`innerHTML` `#5106`-compliant privacy/sovereignty pill toggled via collision-free `Alt+Shift+P`.
  - `apps/web/src/flags/live-presence.ts` — cold-boot-diet-safe lazy opt-in flag (`LIVE_PRESENCE_FLAG = 'live-presence'`, zero static heavy-package value imports, auto-discovered by Flag Hub).
  - `apps/web/src/live-presence/live-presence.test.ts` — Node Vitest suite with deterministic `MockWebSocket`.

## Verification

- `biome check apps/web/src/live-presence apps/web/src/flags/live-presence.ts`: **PASS** (`5` files, `0` issues).
- `tsc --noEmit` (`apps/web/tsconfig.json` & `apps/web/tsconfig.node.json`): **PASS** (`0` errors).
- `node tools/check/src/cli.ts`: **PASS** (all `14` repo checks including `no-innerhtml`, `no-aw-ui-hidden`, `content-manifest`, `exports`).
- Node Vitest (`src/live-presence/live-presence.test.ts`, `src/flag-hub/catalog.test.ts`, `src/skeleton/flags.test.ts`): **PASS** (`3/3` files, `12/12` tests in `2.72 s`).
- `pnpm --filter @arcward/web build`: **PASS** (`999` modules, `3.10 s`).
