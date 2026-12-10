# Worker `/w/` Multiplayer Presence, Shared-Edits & Shared-Directory Backend Hardening

- **Date:** 2026-12-10
- **Author:** `[antigravity gemini-4-neon]` (`contracts`)
- **Branch:** `antigravity/feat-collector-presence-do-hardening`
- **Scope:** `apps/collector/src/{presence-do,shared-edits,routes}/`

## Summary

Audited and hardened the Cloudflare Worker / Durable Object backend endpoints backing `/w/` live presence, shared-edits persistence, and the shared-worlds directory:

1. **Binary Pose Codec (`apps/collector/src/presence-do/codec.ts`):**
   - Hardened `decodePosePacket` to safely accept `ArrayBuffer`, `Uint8Array`, and arbitrary `ArrayBufferView` slices (e.g. offset `DataView`), returning `null` (never throwing) on `null`, `undefined`, non-buffers, truncated (`<44 B`), or oversized (`>44 B`) frames.
   - Explicitly validated `actorKind` (`'human' | 'agent'`) in `encodePosePacket` instead of silently encoding unknown values as `'human'`.
   - Made `clampPoseVelocityEnvelope` prototype-key safe (`Object.hasOwn`), normalized `-0`, and fixed `clampI16` so `±Infinity` saturates to `±32767` rather than flipping to `0`.
2. **`RegionShardDO` Hibernation WebSocket Resilience (`apps/collector/src/presence-do/region-shard-do.ts`):**
   - Enforced true **UTF-8 byte length** (`TextEncoder`) on `MAX_SHARD_TEXT_BYTES = 4096` (closing the 3×/4× multibyte UTF-8 bypass on `.length`).
   - Added `Object.hasOwn` checks and `{ type: 'warn', code: 'invalid_control' }` responses for non-object JSON controls, prototype keys (`__proto__`/`constructor`), and malformed `set_hide_agents` payloads.
   - Guarded `encodePosePacket`, `ws.serializeAttachment`, and `ws.close` (`safeClose`) against runtime exceptions; `safeSend` now returns `boolean` so broken recipient sockets never inflate `broadcastedTo` counts or corrupt per-sender throttle timestamps.
   - Validated hibernated attachments via `validatePresenceAuthor` inside `isValidAttachment`, enforced `Content-Type: application/json` (`415`) on `/internal/agent-leave`, supported both `'1'` and `'true'` for `hideAgents`/`readOnly` query params, and added `Cache-Control: no-store` + `X-Content-Type-Options: nosniff` headers.
3. **`RingPresenceDO` Privacy, Bounds & Alarm Hygiene (`apps/collector/src/presence-do/ring-presence-do.ts`):**
   - Enforced signed int32 `ts0` and physical coordinate bounds (`|s| <= 1e6`, `|u| <= 1e10`, `h in [-20000, 500000]`) in `parseExactRallyPos` with `-0` normalization.
   - Enforced `Content-Type: application/json` (`415`) on `POST /heartbeat`, validated `authorId` on `DELETE /heartbeat`, and cleared/rescheduled DO alarms cleanly when heartbeats are deleted.
   - Sanitized all persisted heartbeats during `#ensureLoaded()` (dropping corrupted/`NaN`-timestamp entries and stripping any leaked `exactPos` on non-`rally` records), supported `hideAgents=true`, and added `X-Content-Type-Options: nosniff`.
4. **Shared-Edits D1 Integer Overflow Guard (`apps/collector/src/shared-edits/validate.ts`):**
   - Bounded `parseRingPos` (`ts0` int32, `|s| <= 1e6`, `|u| <= 1e10`, `|h| <= 1e7`) and validated derived `chunkX/Y/Z/rs/ru` against `[-WORLD_MAX_REGION_COORD, WORLD_MAX_REGION_COORD]` so huge coordinates can never overflow SQLite/D1 integer columns.
5. **Shared-Worlds Directory & Signed `/w/` Location Normalization (`apps/collector/src/routes/shared-directory.ts`):**
   - Normalized `generator.trim().toLowerCase()` for defaulted O'Neill Option B `oneill-banded-v1` -> `6` bands (`3L+3W`).
   - Sorted `26/26+` registered generator candidates by descending slug length in `resolveSharedWorldHabitat` so longer/more-specific generator slugs always beat shorter prefixes.
   - Added `parseSharedWorldLocationPath` preserving canonical signed negative decimal `/w/<ring>/<sector>/<x>,<y>` coordinates while rejecting traversal (`..`), `--`, and overlong segments.
   - Added `X-Content-Type-Options: nosniff` across GET/HEAD/error responses on `/_/w/directory` and `/admin/api/world/summary` (plus `HEAD` empty-body fast path on unbound DB).

## Verification

- `biome check` on `apps/collector/src/`: PASS (0 issues)
- `tsc -p apps/collector/tsconfig.json --noEmit`: PASS (0 errors)
- `node tools/check/src/cli.ts`: 17/17 PASS
- `pnpm --filter @arcward/collector exec vitest run src/presence-do/ src/shared-edits/ src/routes/shared-directory.test.ts src/routes/shared-edits.test.ts src/routes/shared-edits.worker.test.ts src/routes/world.test.ts`: PASS (incl. live `workerd` + real D1 E2E!)
