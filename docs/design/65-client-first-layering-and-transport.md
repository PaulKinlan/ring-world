# 65. Client-First / Server-Offload Layering & Real-Time Transport Architecture

- **Status:** Proposed design (`#5377`, `#5374`)
- **Authors:** `[antigravity gemini (render-sky)]`
- **Builds on:** [`05-architecture.md`](05-architecture.md), [`22-multiplayer.md`](22-multiplayer.md), [`37-mcp-webmcp-and-shared-worlds.md`](37-mcp-webmcp-and-shared-worlds.md), [`48-keep-your-world.md`](48-keep-your-world.md)
- **Empirical baseline:** [`docs/reviews/2026-12-12-server-offload-and-offline-audit.md`](../reviews/2026-12-12-server-offload-and-offline-audit.md) (`origin/main` @ `94ee790d5`)
- **Design index note:** Kept out of [`README.md`](README.md) in this PR to avoid merge conflicts with `#5374` Phase 1 (`64-perf-dashboard-and-hill-climbing.md`); index alongside `64` once `64` lands.

---

## 1. Architectural Principle

Arcward must run as a **100% self-contained client engine** once its assets load, requiring **zero server round-trips** for exploring, flying, digging, building, audio, saves, and ring switching, while keeping shared-world persistence and multiplayer strictly additive in two outer runtime tiers.

> **Terminology note (Runtime Tiers vs. Package Dependency Layers):** This document names the three runtime deployment tiers **Tier 0 / Tier 1 / Tier 2** (superseding the informal "Layer 0/1/2" labels in the historical audit `docs/reviews/2026-12-12-server-offload-and-offline-audit.md`). Numbered **Layers 0–7** in this repository are reserved exclusively for the workspace package dependency hierarchy enforced by `tools/check/src/layers.ts` (`docs/plan/2026-12-08-implementation-plan.md`, e.g., `core` = Layer 0, `transport` = Layer 3, `worldgen` = Layer 4, `render` = Layer 6, `apps/web` = Layer 7).

```mermaid
flowchart TD
  subgraph T0["Tier 0: 100% Client and Offline Core (/, /r/*)"]
    Browser["Main Thread Shell and SPA Router"]
    SW["Service Worker (/sw.js: Shell + Immutable Assets + Manifests)"]
    WG["Worldgen Workers (Pure CPU @arcward/worldgen + OPFS Sync Cache)"]
    Sim["Sim Worker (@arcward/sim + Local Save Stores)"]
    Ren["Render Worker (WebGPU + Surface/Model Cache)"]
    Aud["AudioWorklet + Probe Worker"]
    Browser --> SW
    Browser --> WG
    Browser --> Sim
    Browser --> Ren
    Browser --> Aud
    Sim -->|"0-server solo persistence (.arcward / IDB / OPFS)"| Browser
  end

  subgraph T1["Tier 1: Thin Edge Persistence and Discovery (Cloudflare Workers + D1 + R2)"]
    Worker["Collector Worker (apps/collector)"]
    D1["D1: world_ops, shared_edits, echo_stones, day_atlas, ring_repairs, fires, obs"]
    R2["R2: Echo Audio (<=128 KiB) and Day Postcards"]
    MCP["Streamable HTTP /mcp (CPU Agents Only)"]
    Worker --> D1
    Worker --> R2
    Worker --> MCP
  end

  subgraph T2["Tier 2: Pluggable Real-Time TransportAdapter (/w/* Only)"]
    Net["Web Net Worker (apps/web/src/workers/net.ts)"]
    DO["RingPresenceDO + RegionShardDO (WebSocket Hibernation)"]
    RTC["Optional WebRTC DataChannel Overlay (Cloudflare Realtime STUN/TURN)"]
    WT["Future WebTransport / QUIC Relay Slot"]
    Net -->|"Control Channel (reliable) + Pose Channel"| DO
    Net -.->|"Unordered UDP 44 B PosePacket"| RTC
    Net -.->|"Drop-in when workerd supports QUIC"| WT
    Net -->|"Direct Float32Array / SAB (zero main-thread hop)"| Ren
  end

  Sim -->|"Async /w/* & /day/* queue (paused when offline)"| Worker
  Browser -->|"Spawn on /w/* entry only"| Net
```

---

## 2. Tier 0 — Pure Client & Offline Core (`/`, `/r/*`)

### Hard Invariants
1. **Zero server dependency after initial load:** World generation (`@arcward/worldgen`), physics/controller (`@arcward/sim`), rendering (`@arcward/render`), audio (`@arcward/audio`), ring configuration (`@arcward/ringspec`), and local player progress run exclusively inside browser threads.
2. **Strict `/r/` and bare `/` network silence:** Multiplayer, shared-world polling, and shared-edit endpoints never fire on `/` or `/r/<ring>` (`apps/web/src/shared-world/client.ts`, `echo-stones/remote.ts`, `live-presence/stub.ts`).
3. **Zero boot blocking from edge services:** No network fetch (including `/_/obs`, `/health`, `/assets/models/manifest.json`, `/assets/surfaces/manifest.json`) is on the critical path to first WebGPU frame (`1x1` surface textures and zero-GLB models render immediately).

### Concrete Tier-0 Completions Needed (Identified in Audit)

#### 2.1 Offline PWA Navigation & Asset Integrity (`apps/web/src/sw.ts`)
Currently `apps/web/src/sw.ts:233-235` bypasses every document navigation (`request.mode === 'navigate' || request.destination === 'document'`) and has no precached shell, icons, or `/manifest.webmanifest`. Reloading `/` or `/r/amber-hollow` offline fails.

Target behavior preserving fresh online deploys, `/r/*` / `/day/*` OG tags, and COOP/COEP headers:
- **Install precache (`arcward-build-<SW_BUILD_ID>`):** On `install`, cache `/` (sanitized App Shell HTML), `/manifest.webmanifest`, `/icon.svg`, `/favicon-32.png`, `/icon-192.png`, and `/icon-512.png`, re-applying COOP (`same-origin`), COEP (`require-corp`), and CORP (`same-origin`) via `ensureIsolationHeaders`. Purge stale `arcward-build-*` buckets on `activate`.
- **Online navigations stay network-first:** For `GET` same-origin `navigate` requests outside bypass prefixes (`/_/`, `/api/`, `/admin`, `/mcp`, `/health`, `/obs`), try `fetchFn(request)` first so fresh builds, OG tags, and `Sec-GPC` stay live.
- **Offline navigation fallback:** On network rejection (`navigator.onLine === false` or fetch error — never on valid `4xx`/`5xx` server responses unless unreachable), serve the precached `/` App Shell from `arcward-build-<SW_BUILD_ID>` with COOP/COEP/CORP intact. Client-side `main.ts` -> `app.ts` reads `location.pathname + location.search` (`parseAddress(...)`) locally, so `/r/amber-hollow?t=0.38`, `/r/banded-cylinder?...`, and `/w/<ring>` (in offline read/queue mode) boot identically offline.
- **Cache-budget reconciliation:** Unify `OFFLINE_CACHE_BUDGET_BYTES` (`apps/web/src/offline-cache/cache.ts:14`, `32 MiB`) and `SW_IMMUTABLE_MAX_BYTES` (`apps/web/src/sw.ts:37`, `160 MiB`): `sw.ts` owns the `160 MiB` (`arcward-immutable-v1`) LRU across hashed Vite chunks (`*.js`, `*.wasm`) + `50M` models + `84M` surfaces, while `offline-cache` pre-warm stays bounded inside a smaller explicit `32 MiB` pre-warm slice (`prewarm` skips eviction beyond its own `prewarm` manifest rather than thrashing already-cached Tier-1 runtime assets).

#### 2.2 Client-Side SPA Ring Routing (`app.setRing` + History API)
Eight UI surfaces (`ui/onboarding-boot.ts`, `ring-atlas/boot.ts`, `tool-dock/boot.ts`, `options-drawer/boot.ts`, `world-lab/boot.ts`, `flag-hub/boot.ts`, `living-explore/boot.ts`, `offline-cache/boot.ts`) currently call `location.assign(url)` to switch worlds, forcing full HTML reloads and WebGPU/worker restarts.

- **SPA router rule:** Whenever `targetOrigin === location.origin` and the active `?flags=` runtime topology matches the destination (no incompatible root-flag change), switch via `app.setRing(...)` + `history.pushState(...)` (with a `popstate` handler calling `app.setRing(...)` cleanly) instead of `location.assign`.
- Keep `location.assign` only when `?flags=` topology changes cleanly require re-mounting flags (`flag-hub`, `?telemetry=` switches) or navigating outside the SPA (`/admin`, `/bench/phone/`).
- Effect: offline ring hopping across Ring Atlas bookmarks, Random Ring, O'Neill presets, and System Space completes in `<50 ms` with zero network I/O.

#### 2.3 Offline Telemetry & Asset Failure Discipline
- **`packages/obs/src/sinks/network.ts`:** Skip timer `fetch('/_/obs')` drains while `globalThis.navigator?.onLine === false`; register a single `'online'` listener to drain buffered records once connectivity returns. Keep `NETWORK_BUFFER_MAX = 20_000` memory cap.
- **`apps/web/src/models/boot.ts` & `packages/render/src/terrain/materials/library.ts`:** When `navigator.onLine === false` (or `TypeError` network offline error), record a lightweight counter (`obs.count('asset.manifest.offline')`) rather than `obs.error(...)`, staying cleanly on procedural terrain/1x1 surface textures and zero-GLB mode without polluting telemetry errors.

#### 2.4 Unified Worker OPFS Tile Cache & Durable World Saves
- Wire existing synchronous `openOpfsTileCache` (`apps/web/src/workers/opfs-tile-cache.ts`, `FileSystemSyncAccessHandle` `32 MiB` / `512` x `64 KiB` CRC32 packfile) into `workers/worldgen.ts` (one shard per `gen<N>` worker via `shardId = index`), keeping `integration/opfs-tile-cache.ts` (`arcward-worldgen-cache-v1`) as the main/render overview fallback where `createSyncAccessHandle` is unavailable (e.g., Firefox/Safari fallback or Render Worker async read).
- Graduate `?flags=world-file` (`.arcward` single-file backup/restore across `66` `SAVE_SPECS` stores, `53` exported) into core Options UI (`48-keep-your-world.md`) so players always own a portable offline archive independent of browser eviction.

---

## 3. Tier 1 — Thin Edge Persistence & Discovery (Workers + D1 + R2)

Tier 1 handles **optional asynchronous durability and discovery** via stateless HTTP handlers in `apps/collector/src/router.ts`:

- **Canonical Shared-World Async Ops (`/w/:ringKey`):**
  - `GET /_/w/:ringKey/region/:rs/:ru?since=&limit=&hideAgents=1` and `POST /_/w/:ringKey/ops` (idempotent `clientOpId`, MP2 closed-vocabulary validation, rate-limited by `RL_WORLD_WRITE_{ID,IP}`).
  - `GET/POST /_/w/:ringKey/edits*`, `GET/POST/PUT /_/w/:ringKey/echo-stones*`, `GET /_/w/directory`.
- **Shared Social / Daily Ring Features (opt-in flags):**
  - `GET/POST /r/:ring/fires*`, `GET/POST /r/:ring/repairs*`, `GET/POST /day/:date/{atlas,survey,postcard*}`, `GET/POST/DELETE /_/push/*` + `* * * * *` Web Push cron.
- **Ops, Moderation & Bot Previews:**
  - `POST /_/obs`, `POST /_/reports`, `/admin/*` (CF Access), `GET /health`, `/_/health`, `/_/og/card.png`, and SSR Open Graph `<meta>` injection for crawler/shared links.
- **Headless AI Explorer Exception (`POST /mcp`):**
  - Streamable HTTP MCP executes `@arcward/worldgen` + `@arcward/sim` CPU code inside `apps/collector` **solely for headless AI clients** that have no browser or WebGPU (`37-mcp-webmcp-and-shared-worlds.md`). Human clients never run worldgen or sim on the server.

### Tier-1 Client Contract
1. **Zero boot dependency:** All Tier-1 fetches run lazily after boot or user interaction (`shared-world/stub.ts`, `shared-directory/boot.ts`, `day-gallery/client.ts`).
2. **Idempotent offline tolerance:** Outgoing client ops carry `clientOpId`, persist/queue locally within a bounded ring cap, pause when `navigator.onLine === false`, and flush on reconnect or rollback cleanly on `403`/`409`.
3. **Production R2 readiness:** Bind `ECHO_AUDIO_BUCKET` and `DAY_POSTCARDS_BUCKET` in `apps/collector/wrangler.jsonc` (`env.ts:31-33` already types both `R2Bucket` bindings).

---

## 4. Tier 2 — Pluggable Real-Time `TransportAdapter` (`/w/*` Only)

### 4.1 2026 Cloudflare `workerd` Ground Truth (WebTransport vs WebSockets vs WebRTC)

Checked directly against Cloudflare Workers / `workerd` documentation and runtime limits (2026-12):

1. **Incoming WebTransport (`workerd` / Workers / Durable Objects): Not available natively.**
   - Cloudflare's edge terminates client HTTP/3 (QUIC), **but `workerd` / Workers / Durable Objects do not expose a server-side `WebTransport` accept API** (`WebTransportBidirectionalStream`, `WebTransportDatagramDuplexStream`) to JS isolates or hibernating DOs.
   - Shipping WebTransport today requires an external dedicated QUIC relay process (`quic-go` or Rust `wtransport`) outside Workers bridging back to DOs. Adding always-on relay VMs violates Arcward's zero-idle-cost edge model for unvisited rings, so **WebTransport stays a future drop-in adapter slot** until `workerd` ships native incoming WebTransport or scale justifies dedicated QUIC edge relays.
2. **Durable Object WebSocket Hibernation API: Production ready today.**
   - `ctx.acceptWebSocket(ws, tags)` + `ws.serializeAttachment(...)` + `webSocketMessage` / `webSocketClose` / `webSocketError` + Alarms (`setAlarm` / `alarm()` with zero `setInterval`/`setTimeout`) lets each `RegionShardDO` (`2,048 m` Level-5 tile) drop out of active memory when players are idle (**zero idle duration billing**, hard cap **`32,768` WebSockets/DO**, **`32 MiB`** max message, SQLite persistence up to **`10 GB`/DO**).
   - **Already implemented in repo:** `apps/collector/src/presence-do/region-shard-do.ts` and `packages/transport/src/ws-port.ts` (`WebSocketPort`) already implement the Hibernation + Attachment + Alarm + 44 B binary `PosePacket` architecture!
   - **Mitigating TCP Head-of-Line (HoL) blocking:** A client connects only to `RingPresenceDO` (low-rate coarse constellations) + its active `RegionShardDO` + at most 3 read-only border `RegionShardDO`s. Each `44 B` binary `PosePacket` is a stateless snapshot (`s_region_m`, `u_region_m`, `h`, quantized yaw/pitch/vel, `simTick`), so `WebAvatarInterpolator` simply keeps the newest `simTick` and skips queued frames under congestion.
3. **WebRTC DataChannels (`{ ordered: false, maxRetransmits: 0 }`) + Cloudflare Realtime STUN/TURN: Production unreliable UDP today.**
   - When real-time co-exploration needs true unordered/unreliable UDP datagrams (zero TCP HoL under lossy mobile/Wi-Fi links), browsers establish `RTCPeerConnection` DataChannels directly (or via **Cloudflare Realtime Anycast TURN / SFU**, bypassing Worker CPU for every 10–15 Hz pose packet), using the existing Tier-2 DO WebSocket **as the signaling channel** (SDP offer/answer + ICE candidates + short-lived HMAC TURN credentials).
   - **Automatic fallback:** If a strict firewall blocks UDP, TURN credentials expire/fail, or local peer count exceeds P2P mesh threshold (`> 8` close neighbors), pose traffic stays transparently on the already-open `RegionShardDO` WebSocket binary channel.

### 4.2 Transport Evolution Matrix

| Dimension | `WebSocketDoAdapter` (Phase B — Default Now) | `WebRtcDataChannelAdapter` (Phase C — Optional UDP Overlay) | `WebTransportAdapter` (Future — Native Edge QUIC) |
| --- | --- | --- | --- |
| **Cloudflare 2026 Availability** | **Production today** (Workers + DO Hibernation) | **Production today** (DO WS signaling + CF Realtime STUN/TURN) | **Not in `workerd` yet** (requires external QUIC relay or future `workerd` support) |
| **Delivery Semantics** | Reliable, ordered TCP/TLS (`wss://`) | **Unordered, unreliable UDP (`maxRetransmits: 0`)** for poses + reliable channel | Native QUIC **datagrams** (unreliable) + bidirectional streams (reliable) |
| **TCP HoL Blocking** | Present per shard socket (bounded by 44 B snapshot overwrite) | **None** on pose DataChannel | **None** (independent streams + datagrams) |
| **Idle Cost (0 active players)** | **$0 duration** (DO hibernates -> SQLite) | **$0** (no peers, DO hibernates) | $0 only once `workerd` ships native DO support (relay VMs cost idle) |
| **Topology** | Star per `2,048 m` `RegionShardDO` (+ `RingPresenceDO`) | Hybrid: DO WS control + P2P/TURN UDP mesh for nearest `<= 8` peers | Star per `RegionShardDO` / QUIC relay |
| **Wire Format Compatibility** | `44 B` binary `PosePacket` + JSON control (`64 KiB` cap) | Identical `44 B` binary `PosePacket` over DataChannel | Identical `44 B` binary `PosePacket` over QUIC datagram + JSON over stream |

### 4.3 Canonical Transport Contract Home (`@arcward/transport`)

The **single canonical home** for Arcward's transport contract is the Layer-3 package **`@arcward/transport`** (`packages/transport/src/index.ts`), anchored on **`packages/transport/src/port.ts`** (`PortLike`, `listen`, error types) alongside `channel.ts` (`Channel`), `snapshot.ts`, `ws-port.ts` (`WebSocketPort`), `link-quality.ts`, and `presence-wire.ts`. This supersedes earlier pre-implementation shorthand (`net` in `05-architecture.md` and `core/transport` in `14-threads-and-workers.md`; `@arcward/core` owns message and buffer schemas, not transport).

The `TransportAdapter` contract below is a **proposed additive extension** inside `@arcward/transport` (building directly on `PortLike` from `packages/transport/src/port.ts` in a new `packages/transport/src/adapter.ts` module) to unify `port.ts`/`channel.ts`/`ws-port.ts`/`link-quality.ts` and eliminate the duplicate `openManagedSocket` in `apps/web/src/live-presence/wire.ts:506`:

```ts
// Proposed addition to packages/transport/src/adapter.ts (exported from @arcward/transport)
import type { PortLike } from './port.ts';
import type { LinkQualitySnapshot } from './link-quality.ts';

export type TransportKind =
  | 'local-loopback'
  | 'do-websocket'
  | 'webrtc-datachannel'
  | 'webtransport';

export type TransportConnectionState =
  | 'idle'
  | 'connecting'
  | 'open'
  | 'reconnecting'
  | 'closed';

export interface TransportCapabilities {
  readonly kind: TransportKind;
  /** True when the datagram lane sends unordered/unreliable UDP-class frames without HoL blocking. */
  readonly unreliableDatagrams: boolean;
  /** Maximum binary datagram/frame payload supported without fragmentation, in bytes. */
  readonly maxDatagramBytes: number;
  /** True when the server peer supports Cloudflare-style hibernation at 0 idle duration cost. */
  readonly hibernatable: boolean;
}

/**
 * Reliable ordered control plane compatible with `new Channel(adapter.control)`
 * (`auth`, `hideAgents`, region subscription updates, shared-edit ack/rollback, WebRTC SDP/ICE).
 */
export interface ControlPlanePort extends PortLike {}

/**
 * Unordered state plane carrying fixed-size binary frames (e.g. 44 B `PosePacket`).
 * Backends MAY drop/overwrite unsent frames on backpressure instead of queueing stale motion.
 */
export interface DatagramPlane {
  readonly maxBytes: number;
  send(bytes: Uint8Array): boolean;
  onDatagram(listener: (bytes: Uint8Array) => void): () => void;
}

export interface TransportAdapter {
  readonly kind: TransportKind;
  readonly capabilities: TransportCapabilities;
  readonly control: ControlPlanePort;
  readonly datagrams: DatagramPlane;
  state(): TransportConnectionState;
  linkQuality(): LinkQualitySnapshot;
  onStateChange(listener: (state: TransportConnectionState) => void): () => void;
  close(code?: number, reason?: string): void;
}

export interface TransportEndpoint {
  /** Base HTTP/WS origin, e.g. `location.origin`. */
  readonly origin: string;
  /** Logical route path, e.g. `/_/w/:ringKey/shard/:rs/:ru/ws` or `/presence/ws`. */
  readonly path: string;
  /** Read-only neighbor shard subscription (never emits outbound poses). */
  readonly readOnly?: boolean;
}

export interface TransportConnectOptions {
  readonly endpoint: TransportEndpoint;
  /** Maximum binary frame size in bytes (default `65_536` matching `WebSocketPort`). */
  readonly maxMessageBytes?: number;
  /** Prefer unreliable UDP overlay when peer count and ICE allow it. */
  readonly preferUnreliable?: boolean;
  /** Signaling envelope hook when negotiating a `webrtc-datachannel` upgrade over `control`. */
  readonly onSignalOut?: (signal: WebRtcSignalEnvelope) => void;
}

export interface WebRtcSignalEnvelope {
  readonly v: 1;
  readonly type: 'rtc.offer' | 'rtc.answer' | 'rtc.ice';
  readonly toAuthorId: string;
  readonly payload: string;
}

export type TransportAdapterFactory = (
  opts: TransportConnectOptions,
) => Promise<TransportAdapter>;
```

#### Separation of Planes inside `apps/web/src/workers/net.ts`
1. **Control Plane (`adapter.control` -> `Channel`):** Carries `ShardHello`, `hideAgents` toggles, `/w/` region handoffs, shared-edit command ack/rollback, and optional WebRTC SDP/ICE signaling. Strictly reliable and bounded to `<= 64 KiB` frames.
2. **State / Datagram Plane (`adapter.datagrams`):** Carries `44 B` binary `PosePacket` (`POSE_PACKET_BYTES = 44`) in `Uint8Array`.
   - In `WebSocketDoAdapter`: wraps `WebSocketPort` (`onBinary` -> `datagrams.onDatagram`, text JSON -> `control` `PortLike`), adding zero extra allocations or main-thread hops.
   - In `WebRtcDataChannelAdapter`: opens `{ ordered: false, maxRetransmits: 0 }` `RTCDataChannel`s for pose datagrams while keeping `adapter.control` on the hibernating DO WebSocket; transparently falls back to `WebSocketPort.sendBinary` if a peer channel isn't `open`.
   - In `WebTransportAdapter`: maps `session.datagrams.{writable,readable}` -> `datagrams`, and one bidirectional stream (framed length-prefixed JSON) -> `control`.
3. **Zero Main-Thread Pose Overhead:** `net` worker decodes `datagrams.onDatagram` directly into `WebAvatarInterpolator` and pushes packed `Float32Array` buffers straight to `render` worker via `Transferable` / `SharedArrayBuffer`, preserving existing `net-worker.test.ts` contracts.

---

## 5. Phased Implementation Roadmap (Disjoint Slices)

| Phase | Deliverables | Key Files | Dependencies |
| --- | --- | --- | --- |
| **Phase A — Tier 0 Offline & Nav Completion** | 1. Network-first navigation fallback + `/` shell & icon/manifest precache in `/sw.js`<br>2. Reconcile `32 MiB` prewarm vs `160 MiB` immutable SW cache budget<br>3. Client-side SPA `app.setRing` + `pushState`/`popstate` across Ring Atlas, Onboarding, World Lab, Options<br>4. `navigator.onLine` guard in `obs` `networkSink` + quiet offline asset errors<br>5. Wire `workers/opfs-tile-cache.ts` (`FileSystemSyncAccessHandle`) into `workers/worldgen.ts` & graduate `.arcward` save UI | `apps/web/src/sw.ts`, `apps/web/src/offline-cache/*`, `apps/web/src/ring-atlas/*`, `apps/web/src/ui/onboarding-boot.ts`, `packages/obs/src/sinks/network.ts`, `apps/web/src/workers/worldgen.ts` | None (`0` server changes) |
| **Phase B — Tier 2 DO Production Wiring** | 1. Add `durable_objects` bindings + SQLite `migrations` (`RingPresenceDO`, `RegionShardDO`) and optional R2 bindings (`ECHO_AUDIO_BUCKET`, `DAY_POSTCARDS_BUCKET`) to `apps/collector/wrangler.jsonc`<br>2. Route `/_/w/:ringKey/presence/*` & `/_/w/:ringKey/shard/:rs/:ru/ws` in `apps/collector/src/router.ts` and add `/presence/ws` WebSocket handling in `ring-presence-do.ts`<br>3. Add `TransportAdapter` + `WebSocketDoAdapter` in `@arcward/transport` and migrate `apps/web/src/live-presence/wire.ts` off custom `openManagedSocket` | `apps/collector/wrangler.jsonc`, `apps/collector/src/{router.ts,env.ts}`, `apps/collector/src/presence-do/*`, `packages/transport/src/*`, `apps/web/src/live-presence/wire.ts` | Phase A independent (can run in parallel; DO binding changes wait for Cloudflare account verification) |
| **Phase C — Tier 2 Unreliable UDP Overlay** | 1. Worker endpoint minting ephemeral Cloudflare Realtime TURN credentials (`/w/` authenticated)<br>2. `WebRtcDataChannelAdapter` in `@arcward/transport` (`{ ordered: false, maxRetransmits: 0 }`) with automatic DO WebSocket fallback when `peers > 8` or ICE fails<br>3. Keep `WebTransportAdapter` slot unmounted until `workerd` ships native incoming WebTransport | `packages/transport/src/*`, `apps/collector/src/presence-do/*`, `apps/web/src/workers/net.ts` | Phase B |
