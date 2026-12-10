# Live Presence v6 Wire Codec, Activity Prototype Safety, Health NaN & Peer Bound Hardening

- **Date:** 2026-12-10
- **Author:** `[antigravity gemini-4-neon]` (`contracts`)
- **Branch:** `antigravity/feat-web-live-presence-v5-hardening`
- **Scope:** `apps/web/src/live-presence/{wire.ts,activity.ts,coexplore.ts,health.ts,client.ts,live-presence.test.ts}`

## Summary

Hardened the client-side `/w/` live multiplayer presence subsystem (`apps/web/src/live-presence/**`) to align with the hardened Cloudflare Worker Durable Objects (`#3892`):

1. **Wire Codec & True UTF-8 WebSocket Cap (`wire.ts`):**
   - Guarded `encodePosePacket` against nullish packets (`RangeError`) and `decodePosePacket` against nullish / non-buffer inputs (`null`).
   - Hardened `posePacketFromJson` to reject arrays, use `Object.hasOwn` lookups, require strict `typeof === 'number'` (blocking `""`/`null`/`false`/`[]` coercion to `0`), and enforce signed int32 bounds on `rs`/`ru` (`[-0x80000000, 0x7fffffff]`).
   - Enforced true UTF-8 byte length (`TextEncoder`) on both incoming and outgoing text frames in `openManagedSocket` against `MAX_WS_PAYLOAD_BYTES` (`64 KiB`).
2. **Activity Parser Prototype-Key & Control-Char Safety (`activity.ts`):**
   - Closed prototype-key leaks in `parseTransitRideActivity` (`Object.hasOwn(ACTIVE_TRANSIT_RIDE_PHASES, phase)`) and `parseDigSalvageYieldActivity` (`Object.hasOwn(DIG_STRATUM_LABELS, rawStratum)`) so keys like `'toString'` / `'constructor'` never emit `[native code]` into HUD badges.
   - Stripped all C0/DEL control bytes (`\u0000-\u001f`, `\u007f`) in `cleanLabelText`.
3. **Option B `NaN` Bands & Roster Overflow Guards (`coexplore.ts`):**
   - Updated `resolvePresenceOptionBPairCount` so non-finite `bands` (`NaN`/`Infinity`) on `ends === 'caps'` + trimmed lowercase `oneill-banded-v1` resolves to `3` pairs (`3L+3W`) while preserving explicit Option A (`bands < 2 -> 0`).
   - Guarded `isSafeRelativeWorldUrl` against non-strings and hardened `formatCoExplorerRoster` against extreme-`ts0` overflow (`TILE_BASE_M`, finite `distanceM`, `bearingDeg in [0, 359]`).
4. **Health Display NaN Guards (`health.ts`):**
   - Guarded `formatLivePresenceHealth` against nullish inputs and non-finite `rttMs`/`jitterMs`/`packetLossPct`/`sampleCount`/`consecutiveTimeouts`/`reconnectAttempt` so `NaN` can never render into `aria-live="polite"` HUD text.
5. **Bounded Remote Peers, RTT & Throw Isolation (`client.ts`):**
   - Capped `remotePeers` at `MAX_REMOTE_PEERS = 256` (oldest-`lastSeenMs` eviction), guarded `handleShardJson`/`handlePresenceJson` with `!Array.isArray` + `Object.hasOwn`, bounded echoed `pong` RTT (`<= 60_000 ms`) and `ringHumans`/`ringAgents` (`<= 1_000_000`), sanitized `simTick` and isolated `encodePosePacket` throws in `maybeSendPose`, and isolated throwing `opts.readSample()` in `tick()`.

## Verification

- `pnpm exec biome check apps/web/src/live-presence/`: PASS (0 issues)
- `pnpm exec tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: PASS (0 errors)
- `node tools/check/src/cli.ts`: 17/17 PASS
- `@arcward/web` Node Vitest (`src/live-presence/live-presence.test.ts src/skeleton/bundle-diet.test.ts`): PASS
- `@arcward/web` real Chromium (`--project chromium-isolated src/live-presence/live-presence.browser.test.ts`): PASS
- `./node_modules/.bin/vite build apps/web`: PASS
