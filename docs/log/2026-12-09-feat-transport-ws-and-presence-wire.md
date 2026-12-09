# 2026-12-09 — Phase-2 Multiplayer Transport: 44-Byte Binary Pose Codec & `WebSocketPort`

- **Tool / Model:** `[antigravity gemini-4-neon]` (`testkit-fix`)
- **Branch:** `antigravity/feat-transport-ws-and-presence-wire`

## Summary (`docs/design/37-mcp-webmcp-and-shared-worlds.md`)
Adds the Phase-2 live presence transport primitives to `@arcward/transport` (zero `packages/core` or lockfile edits):

- `packages/transport/src/presence-wire.ts`:
  - Fixed **44-byte** little-endian binary pose packet codec (`encodePosePacket` / `decodePosePacket`, `POSE_PACKET_BYTES = 44`, `POSE_PACKET_VERSION = 1`) carrying naturally aligned `ver|actorKind|mode`, `emote`, `u16 entityId`, `u32 simTick`, `f64 sRegionM`, `f32 uRegionM`, `f32 h`, quantized `i16` `yaw/pitch/vx/vy/vz`, and Level-5 `i32 (rs, ru)` region indices, plus JSON debug mirrors (`posePacketToJson` / `posePacketFromJson`) and strict NaN/Infinity/range/version/enum validation.
  - MP3 interest-management tier selector (`selectPresenceInterest`: nearest `16` @ `10 Hz`, `17..32` @ `2 Hz`, `>32` @ `0.5 Hz`, deterministic tie-break, `hideAgents` human-sovereignty filter) and local send rate helpers (`poseSendRateHz` / `poseSendIntervalMs`: `10 Hz` walk, `15 Hz` craft, `0 Hz` idle for Durable Object hibernation).
- `packages/transport/src/ws-port.ts`:
  - Thin `WebSocketPort` implementing `PortLike` over both browser `WebSocket` and Cloudflare `workerd` `WebSocketPair` (`acceptSocket: true`, direct Hibernation API `deliverMessage()` ingress, FIFO `CONNECTING` queue, raw binary frame passthrough via `onBinary`, `64 KiB` payload cap, malformed-JSON isolation, idempotent `dispose()`).
- `packages/transport/src/index.ts`: exports the new symbols cleanly.
- `packages/transport/src/{presence-wire,ws-port}.test.ts`: comprehensive deterministic Node test suites.

## Verification
- `pnpm --filter @arcward/transport lint` (Biome): 29 files checked, 0 issues.
- `node tools/check/src/cli.ts`: 14/14 repo checks PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden, content-manifest`).
- `pnpm --filter @arcward/transport typecheck`: `tsc --noEmit -p tsconfig.json` PASS.
- `pnpm --filter @arcward/transport exec vitest run --project node`: 6/6 files, 25/25 tests PASS in 1.41s (`presence-wire.test.ts` 4/4, `ws-port.test.ts` 3/3, `heap.test.ts` 5/5, `lifecycle.test.ts` 11/11, `index.test.ts` 1/1, `stress.test.ts` 1/1).
