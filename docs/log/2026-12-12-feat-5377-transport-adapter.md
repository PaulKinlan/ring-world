# 2026-12-12: Track C Design 65 Phase B.3 — Pluggable `TransportAdapter` & `WebSocketDoAdapter` (`Refs #5377`)

- **Branch:** `antigravity/feat-5377-transport-adapter` (from `origin/main` `3944e1347`)
- **Design Doc:** `docs/design/65-client-first-layering-and-transport.md` (Section 4.3, Phase B.3)
- **Owner:** `[antigravity gemini-flash-next]` (`player-controller`)

## Summary of Changes

1. **Canonical `TransportAdapter` contract & runtime probe (`packages/transport/src/adapter.ts` — `106 <= 600` LOC):**
   - Defines `TransportKind` (`'local-loopback' | 'do-websocket' | 'webrtc-datachannel' | 'webtransport'`), `TransportConnectionState`, `TransportCapabilities`, `RuntimeTransportCapabilities`, `ControlPlanePort` (`PortLike`), `DatagramPlane`, `TransportAdapter`, `TransportEndpoint`, `TransportConnectOptions`, `WebRtcSignalEnvelope`, and `TransportAdapterFactory`.
   - Adds exception-safe `probeTransportCapabilities(env?)` probing `WebSocket`, `RTCPeerConnection`, and `WebTransport` across browser, worker, and Node contexts.
2. **`WebSocketDoAdapter` (`packages/transport/src/ws-do-adapter.ts` — `548 <= 600` LOC):**
   - Implements `createWebSocketDoAdapter(opts?)` composing `WebSocketPort` + `ReconnectBackoff` + `LinkQualityTracker` without modifying `channel.ts`, `job-pool.ts`, `snapshot.ts`, or `ws-port.ts`.
   - Routes JSON control traffic cleanly through `adapter.control` (compatible with `new Channel(adapter.control)`) + `onControl` and binary frames (e.g. `44 B` `PosePacket`) exclusively through `adapter.datagrams` / `onDatagram` (`deliverBinaryAsMessage: false`).
   - Enforces bounded drop-oldest datagram queueing under connect or `bufferedAmount >= congestionBytes` backpressure, rejects outbound datagrams on `readOnly` neighbor shard endpoints, routes all socket/parse/callback errors strictly to `onError` (`0` raw `console.*` calls), supports `AbortSignal` on `connect()`, and cleanly cancels pending connect/reconnect timers on `close()`.
3. **Public exports & pure-Node verification (`packages/transport/src/index.ts`, `packages/transport/src/adapter.test.ts`):**
   - Re-exports all adapter contracts and `createWebSocketDoAdapter` from `@arcward/transport`.
   - Adds unit tests verifying `probeTransportCapabilities()`, bidirectional `Channel` control vs `44 B` binary `PosePacket` datagram separation, bounded drop-oldest datagram eviction & recovery, `readOnly` enforcement, `AbortSignal`, deterministic `ReconnectBackoff`, and `close()` timer teardown.

## Checks & Measurements

- Initial pre-PR verification: `@arcward/transport` `tsc --noEmit`, Biome check, `vitest run --project node` (`8/8` files, `36/36` tests), and `node tools/check/src/cli.ts` (`21/21` repo checks) passed; full strict check run recorded before Ready.
