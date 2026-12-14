// Stateful Phase-2 live-presence client (`docs/design/37-mcp-webmcp-and-shared-worlds.md`).
// Connects to `RingPresenceDO` + active Level-5 (2,048 m) `RegionShardDO` + up to 3 read-only
// border-neighbor shards (< 256 m border margin), enforces `'stealth'` privacy default and
// `/r/` zero-network silence, adapts pose send rate (`10 Hz` walk / `15 Hz` craft / `0 Hz` idle),
// and emits decoded remote human + AI-agent poses for `ExplorerAvatarsPass` (`arcward:explorer-avatars`).
import { deltaPosS, type RingPos } from '@arcward/core';
import {
  type LinkQualitySnapshot,
  LinkQualityTracker,
  ReconnectBackoff,
  type ReconnectBackoffConfig,
} from '@arcward/transport';
import {
  parseRegionChange,
  regionRefresh,
  type ShardEvent,
} from '../shared-world/region-refresh.ts';
import {
  neighborRegionCoords,
  regionCoordForPos,
  regionKey,
  SHARED_WORLD_BORDER_MARGIN_M,
  type SharedWorldRegionCoord,
} from '../shared-world/types.ts';
import {
  clampReconnectDelayMs,
  DEFAULT_MAX_CONNECT_FAILURES,
  defaultOrigin,
  defaultSocketFactory,
  hashString32,
  isValidPos,
  PresenceFallbackTracker,
  randomEntityId,
} from './fallback.ts';
import type { NetWorkerOutMessage } from './net-protocol.ts';
import { acquireSharedNetWorkerHost, type NetWorkerHost } from './net-worker-host.ts';
import {
  buildRegionShardWsUrl,
  buildRingPresenceWsUrl,
  decodePosePacket,
  encodePosePacket,
  type ManagedSocket,
  openManagedSocket,
  POSE_PACKET_BYTES,
  type PosePacket,
  type PresenceActorKind,
  type PresenceEmote,
  type PresenceMoveMode,
  posePacketFromJson,
  posePacketToRingPos,
  poseSendIntervalMs,
  ringPosToRegionLocal,
  type WebSocketFactory,
} from './wire.ts';
import {
  createWsErrorReporter,
  dispatchWsFailure,
  type WsChannelKind,
  type WsFailureRecord,
} from './ws-telemetry.ts';

export type LivePresenceVisibility = 'stealth' | 'public';

export interface LocalExplorerSample {
  readonly pos: RingPos;
  readonly yaw: number;
  readonly pitch: number;
  readonly vx?: number;
  readonly vy?: number;
  readonly vz?: number;
  readonly mode?: PresenceMoveMode;
  readonly emote?: PresenceEmote;
  readonly simTick?: number;
}

export interface RemoteExplorerActor {
  readonly entityId: number;
  readonly actorKind: PresenceActorKind;
  readonly mode: PresenceMoveMode;
  readonly emote: PresenceEmote;
  readonly pos: RingPos;
  readonly yaw: number;
  readonly pitch: number;
  readonly vx: number;
  readonly vy: number;
  readonly vz: number;
  readonly rs: number;
  readonly ru: number;
  readonly lastSeenMs: number;
}

export interface ExplorerAvatarsPayload {
  readonly ringKey: string;
  readonly hideAgents: boolean;
  readonly actors: readonly RemoteExplorerActor[];
  /** True when the dedicated `net` Web Worker already streamed these avatars directly to Render Worker. */
  readonly fedDirectToRender?: boolean;
}

export interface LivePresenceStatus {
  readonly active: boolean;
  readonly sharedMode: boolean;
  readonly ringKey: string;
  readonly visibility: LivePresenceVisibility;
  readonly hideAgents: boolean;
  readonly activeRegion: SharedWorldRegionCoord | null;
  readonly neighborRegions: readonly SharedWorldRegionCoord[];
  readonly connectedShards: number;
  readonly presenceConnected: boolean;
  readonly nearbyHumans: number;
  readonly nearbyAgents: number;
  readonly ringHumans: number;
  readonly ringAgents: number;
  readonly idling: boolean;
  /** Rolling EWMA RTT, jitter, packet loss & link-health classification (`@arcward/transport`). */
  readonly linkQuality: LinkQualitySnapshot;
  /** True when at least one presence/shard socket is waiting on deterministic reconnect backoff. */
  readonly reconnecting: boolean;
  /** Milliseconds remaining until the next scheduled reconnect attempt, or `null` when not backing off. */
  readonly reconnectInMs: number | null;
  /** Highest consecutive retry attempt across active sockets (`0` when healthy). */
  readonly reconnectAttempt: number;
  /** True when repeated upgrade failures paused reconnect churn for calm solo exploration. */
  readonly unavailable: boolean;
}

export interface LivePresenceClientOptions {
  readonly ringKey: string;
  readonly circumferenceM: number;
  /** True only on canonical shared `/w/<ring>` routes; false keeps zero network activity. */
  readonly sharedMode: boolean;
  /** Collector origin (`https://...` or `wss://...`). Defaults to `location.origin`. */
  readonly origin?: string;
  /** Local numeric entity id (`1..65535`). Auto-generated if omitted. */
  readonly localEntityId?: number;
  /** Initial privacy visibility (`32-telemetry-privacy.md`: MUST default to `'stealth'`). */
  readonly initialVisibility?: LivePresenceVisibility;
  /** Initial AI explorer filter (`false` = show with distinct AI holo-badge). */
  readonly initialHideAgents?: boolean;
  /** Border margin in metres for read-only neighbor shard subscriptions (default `256 m`). */
  readonly borderMarginM?: number;
  /** Stale remote actor timeout in ms (default `12,000 ms`). */
  readonly stalePeerMs?: number;
  /** RingPresenceDO coarse heartbeat interval in ms (default `30,000 ms`). */
  readonly heartbeatIntervalMs?: number;
  /** Idle duration threshold (ms) before dropping pose send rate to `0 Hz` (default `1,500 ms`). */
  readonly idleThresholdMs?: number;
  /** Heartbeat/ping RTT probe interval in ms (default `5,000 ms`). */
  readonly pingIntervalMs?: number;
  /** Timeout in ms before an unanswered probe counts as lost (default `4,000 ms`). */
  readonly pingTimeoutMs?: number;
  /** Optional deterministic reconnect backoff config (`@arcward/transport`). */
  readonly reconnectBackoff?: ReconnectBackoffConfig;
  /** Consecutive never-opened upgrade failures before pausing reconnect churn (default `3`). */
  readonly maxConnectFailures?: number;
  /** Optional `LinkQualityTracker` ring-buffer capacity (`4..256`, default `32`). */
  readonly linkWindowSize?: number;
  /** Optional WebSocket factory override for deterministic unit tests. */
  readonly createSocket?: WebSocketFactory;
  /** Optional clock override in ms (defaults to `Date.now`). */
  readonly nowMs?: () => number;
  /** Live view reader invoked on ticks. */
  readonly readSample?: () => LocalExplorerSample | null;
  /** Callback when remote avatar list changes (wired to `arcward:explorer-avatars`). */
  readonly onAvatarsChange?: (payload: ExplorerAvatarsPayload) => void;
  /** Callback when client status updates. */
  readonly onStatusChange?: (status: LivePresenceStatus) => void;
  /** Run WebSockets & 44 B PosePacket decode/encode in the dedicated `net` Web Worker (default `true` in browsers). */
  readonly useWorker?: boolean;
  /** Optional `NetWorkerHost` injection for deterministic worker tests. */
  readonly netHost?: NetWorkerHost | null;
  /** Worker bridge; direct connections deliver to the page refresher by default. */
  readonly onShardEvent?: (event: ShardEvent) => void;
  /** Optional hook receiving scrubbed WebSocket failure telemetry (`net.ws_error`). */
  readonly onSocketError?: (rec: WsFailureRecord) => void;
}

export interface LivePresenceClient {
  status(): LivePresenceStatus;
  actors(): readonly RemoteExplorerActor[];
  setVisibility(visibility: LivePresenceVisibility): void;
  setHideAgents(hide: boolean): void;
  setRing(ringKey: string, circumferenceM: number): void;
  /** Resets backoff timers and triggers immediate reconnection/probe after tab wakeup or network restore. */
  handleWakeup(): void;
  /** Marks transport link offline immediately on browser `offline` events. */
  handleOffline(): void;
  tick(sample?: LocalExplorerSample | null): void;
  stop(): void;
}

interface ShardConnection {
  readonly key: string;
  readonly coord: SharedWorldRegionCoord;
  readOnly: boolean;
  socket: ManagedSocket;
}

const DEFAULT_STALE_PEER_MS = 12_000;
const DEFAULT_HEARTBEAT_MS = 30_000;
const DEFAULT_IDLE_THRESHOLD_MS = 1_500;
const DEFAULT_PING_INTERVAL_MS = 5_000;
const DEFAULT_PING_TIMEOUT_MS = 4_000;
const IDLE_POS_EPS_M = 0.05;
const IDLE_ANGLE_EPS_RAD = 0.01;
const MAX_REMOTE_ACTORS = 64;
const MAX_REMOTE_PEERS = 256;
const MAX_RING_COUNT = 1_000_000;
const MAX_RTT_SAMPLE_MS = 60_000;
const DEFAULT_SEED = 0x9e3779b9;

function own(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function isNavigatorOnline(): boolean {
  try {
    const nav = (globalThis as { navigator?: { onLine?: unknown } }).navigator;
    return nav?.onLine !== false;
  } catch {
    return true;
  }
}

function createWorkerBackedLivePresenceClient(
  host: NetWorkerHost,
  safeOpts: Partial<LivePresenceClientOptions>,
): LivePresenceClient {
  const id = host.nextClientId();
  const sharedMode = safeOpts.sharedMode === true;
  let stopped = false;
  let cachedActors: readonly RemoteExplorerActor[] = [];
  const initRingKey = typeof safeOpts.ringKey === 'string' ? safeOpts.ringKey : '';
  const initCirc =
    typeof safeOpts.circumferenceM === 'number' &&
    Number.isFinite(safeOpts.circumferenceM) &&
    safeOpts.circumferenceM > 0
      ? safeOpts.circumferenceM
      : 0;
  const initVisibility: LivePresenceVisibility =
    safeOpts.initialVisibility === 'public' ? 'public' : 'stealth';
  const initHideAgents = safeOpts.initialHideAgents === true;
  const initialLink = new LinkQualityTracker({
    windowSize: safeOpts.linkWindowSize,
    connected: false,
  }).getSnapshot();

  let cachedStatus: LivePresenceStatus = {
    active: true,
    sharedMode,
    ringKey: initRingKey,
    visibility: initVisibility,
    hideAgents: initHideAgents,
    activeRegion: null,
    neighborRegions: [],
    connectedShards: 0,
    presenceConnected: false,
    nearbyHumans: 0,
    nearbyAgents: 0,
    ringHumans: 0,
    ringAgents: 0,
    idling: false,
    linkQuality: initialLink,
    reconnecting: false,
    reconnectInMs: null,
    reconnectAttempt: 0,
    unavailable: false,
  };

  const wsTelemetry = createWsErrorReporter();
  const links = new Map<string, ShardEvent>();
  const clearLinks = () => {
    for (const event of links.values()) {
      if (event.type === 'link') regionRefresh.receive({ ...event, open: false });
    }
    links.clear();
  };
  const unsub = host.subscribe((msg: NetWorkerOutMessage) => {
    if (stopped) return;
    if (msg.type === 'lp:shard' && msg.id === id) {
      const event = msg.event;
      if (event.ringKey !== cachedStatus.ringKey) return;
      if (event.type === 'link') {
        if (event.open) links.set(regionKey(event), event);
        else links.delete(regionKey(event));
      }
      regionRefresh.receive(event);
      return;
    }
    if (msg.type === 'lp:wsError' && msg.id === id) {
      dispatchWsFailure(wsTelemetry, msg, safeOpts.onSocketError);
      return;
    }
    if (msg.type === 'lp:status' && msg.id === id) {
      cachedStatus = msg.status;
      if (safeOpts.onStatusChange) {
        try {
          safeOpts.onStatusChange(cachedStatus);
        } catch {
          // Isolate listener throws.
        }
      }
      return;
    }
    if (msg.type === 'lp:actors' && msg.id === id) {
      cachedActors = msg.actors;
      if (safeOpts.onAvatarsChange) {
        try {
          safeOpts.onAvatarsChange({
            ringKey: msg.ringKey,
            hideAgents: msg.hideAgents,
            actors: msg.actors,
            fedDirectToRender: msg.fedDirectToRender,
          });
        } catch {
          // Isolate listener throws.
        }
      }
    }
  });

  host.post({
    type: 'lp:init',
    id,
    config: {
      ringKey: initRingKey,
      circumferenceM: initCirc,
      sharedMode,
      origin: typeof safeOpts.origin === 'string' ? safeOpts.origin : defaultOrigin(),
      localEntityId: safeOpts.localEntityId,
      initialVisibility: initVisibility,
      initialHideAgents: initHideAgents,
      borderMarginM: safeOpts.borderMarginM,
      stalePeerMs: safeOpts.stalePeerMs,
      heartbeatIntervalMs: safeOpts.heartbeatIntervalMs,
      idleThresholdMs: safeOpts.idleThresholdMs,
      pingIntervalMs: safeOpts.pingIntervalMs,
      pingTimeoutMs: safeOpts.pingTimeoutMs,
      reconnectBackoff: safeOpts.reconnectBackoff,
      maxConnectFailures: safeOpts.maxConnectFailures,
      linkWindowSize: safeOpts.linkWindowSize,
    },
  });

  return {
    status: () => cachedStatus,
    actors: () => cachedActors,
    setVisibility(next) {
      if (stopped) return;
      const v: LivePresenceVisibility = next === 'public' ? 'public' : 'stealth';
      cachedStatus = { ...cachedStatus, visibility: v };
      host.post({ type: 'lp:setVisibility', id, visibility: v });
    },
    setHideAgents(hide) {
      if (stopped) return;
      const next = Boolean(hide);
      cachedStatus = { ...cachedStatus, hideAgents: next };
      host.post({ type: 'lp:setHideAgents', id, hide: next });
    },
    setRing(nextRingKey, nextCirc) {
      if (stopped) return;
      if (nextRingKey !== cachedStatus.ringKey) clearLinks();
      cachedActors = [];
      cachedStatus = {
        ...cachedStatus,
        ringKey: nextRingKey,
        activeRegion: null,
        neighborRegions: [],
      };
      host.post({ type: 'lp:setRing', id, ringKey: nextRingKey, circumferenceM: nextCirc });
    },
    handleWakeup() {
      if (stopped) return;
      host.post({ type: 'lp:wakeup', id });
    },
    handleOffline() {
      if (stopped) return;
      host.post({ type: 'lp:offline', id });
    },
    tick(explicitSample) {
      if (stopped) return;
      let sample: LocalExplorerSample | null | undefined = explicitSample;
      if (sample === undefined && typeof safeOpts.readSample === 'function') {
        try {
          sample = safeOpts.readSample();
        } catch {
          sample = null;
        }
      }
      host.post({ type: 'lp:tick', id, sample: sample ?? null });
    },
    stop() {
      if (stopped) return;
      stopped = true;
      cachedActors = [];
      cachedStatus = {
        ...cachedStatus,
        active: false,
        presenceConnected: false,
        connectedShards: 0,
      };
      clearLinks();
      unsub();
      host.post({ type: 'lp:stop', id });
      host.release();
    },
  };
}

/** Creates the stateful Phase-2 live-presence client. */
export function createLivePresenceClient(opts: LivePresenceClientOptions): LivePresenceClient {
  const safeOpts: Partial<LivePresenceClientOptions> =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};

  // Offload live-presence WebSockets + 44 B PosePacket codec to the dedicated `net` Web Worker
  // in real browser `/w/<ring>` sessions (keeping `/r/` zero-worker & test fakes in-process).
  const canUseWorker =
    safeOpts.sharedMode === true &&
    safeOpts.useWorker !== false &&
    typeof safeOpts.createSocket !== 'function' &&
    typeof safeOpts.nowMs !== 'function';
  if (canUseWorker) {
    let host: NetWorkerHost | null = null;
    if (safeOpts.netHost) {
      safeOpts.netHost.retain();
      host = safeOpts.netHost;
    } else {
      host = acquireSharedNetWorkerHost();
    }
    if (host) {
      return createWorkerBackedLivePresenceClient(host, safeOpts);
    }
  }
  const rawNowMs = typeof safeOpts.nowMs === 'function' ? safeOpts.nowMs : () => Date.now();
  const nowMs = (): number => {
    try {
      const t = rawNowMs();
      return typeof t === 'number' && Number.isFinite(t) ? t : Date.now();
    } catch {
      return Date.now();
    }
  };
  const createSocket =
    typeof safeOpts.createSocket === 'function' ? safeOpts.createSocket : defaultSocketFactory();
  const origin = typeof safeOpts.origin === 'string' ? safeOpts.origin : defaultOrigin();
  const sharedMode = safeOpts.sharedMode === true;
  const optMs = (v: unknown, min: number, def: number): number =>
    typeof v === 'number' && Number.isFinite(v) ? Math.max(min, v) : def;
  const borderMarginM = optMs(safeOpts.borderMarginM, 0, SHARED_WORLD_BORDER_MARGIN_M);
  const stalePeerMs = optMs(safeOpts.stalePeerMs, 1_000, DEFAULT_STALE_PEER_MS);
  const heartbeatIntervalMs = optMs(safeOpts.heartbeatIntervalMs, 5_000, DEFAULT_HEARTBEAT_MS);
  const idleThresholdMs = optMs(safeOpts.idleThresholdMs, 250, DEFAULT_IDLE_THRESHOLD_MS);
  const pingIntervalMs = optMs(safeOpts.pingIntervalMs, 500, DEFAULT_PING_INTERVAL_MS);
  const pingTimeoutMs = optMs(safeOpts.pingTimeoutMs, 250, DEFAULT_PING_TIMEOUT_MS);
  const backoffConfig: ReconnectBackoffConfig =
    safeOpts.reconnectBackoff &&
    typeof safeOpts.reconnectBackoff === 'object' &&
    !Array.isArray(safeOpts.reconnectBackoff)
      ? safeOpts.reconnectBackoff
      : {};
  const baseSeed =
    typeof backoffConfig.seed === 'number' && Number.isFinite(backoffConfig.seed)
      ? backoffConfig.seed
      : DEFAULT_SEED;
  const localEntityId =
    Number.isInteger(safeOpts.localEntityId) &&
    (safeOpts.localEntityId as number) >= 1 &&
    (safeOpts.localEntityId as number) <= 0xffff
      ? (safeOpts.localEntityId as number)
      : randomEntityId();

  let ringKey = typeof safeOpts.ringKey === 'string' ? safeOpts.ringKey : '';
  let circumferenceM =
    typeof safeOpts.circumferenceM === 'number' &&
    Number.isFinite(safeOpts.circumferenceM) &&
    safeOpts.circumferenceM > 0
      ? safeOpts.circumferenceM
      : 0;
  // Strictly default to `'stealth'` per `32-telemetry-privacy.md`.
  let visibility: LivePresenceVisibility =
    safeOpts.initialVisibility === 'public' ? 'public' : 'stealth';
  let hideAgents = safeOpts.initialHideAgents === true;
  let stopped = false;
  let browserOffline = false;
  const isOffline = (): boolean => browserOffline || !isNavigatorOnline();

  let activeRegion: SharedWorldRegionCoord | null = null;
  let neighborRegions: SharedWorldRegionCoord[] = [];
  let presenceSocket: ManagedSocket | null = null;
  const shards = new Map<string, ShardConnection>();
  const remotePeers = new Map<number, RemoteExplorerActor>();

  let ringHumans = 0;
  let ringAgents = 0;
  let lastPoseSentMs = -1;
  let lastHeartbeatSentMs = -1;
  let lastPingSentMs = -1;
  let pendingHeartbeatSentMs: number | null = null;
  let pendingPing: { sentAtMs: number; source: 'shard' | 'presence'; shardKey?: string } | null =
    null;
  let lastMovementMs = nowMs();
  let idling = false;
  let lastLocalSample: { pos: RingPos; yaw: number; pitch: number } | null = null;
  let lastKnownPos: RingPos | null = null;
  let forceImmediatePose = visibility === 'public';
  let lastCountdownBucket: number | null = null;
  const poseScratch = new Uint8Array(POSE_PACKET_BYTES);

  const linkTracker = new LinkQualityTracker({
    windowSize: safeOpts.linkWindowSize,
    connected: false,
  });
  const PRESENCE_KEY = '__presence__';
  const fallback = new PresenceFallbackTracker(
    safeOpts.maxConnectFailures ?? DEFAULT_MAX_CONNECT_FAILURES,
  );
  const reconnectBackoffs = new Map<string, ReconnectBackoff>();
  const reconnectAtMs = new Map<string, number>();
  const reconnectTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const wsTelemetry = createWsErrorReporter({ nowMs, emit: safeOpts.onSocketError });

  const getBackoff = (key: string): ReconnectBackoff => {
    let backoff = reconnectBackoffs.get(key);
    if (!backoff) {
      backoff = new ReconnectBackoff(
        key === PRESENCE_KEY
          ? backoffConfig
          : { ...backoffConfig, seed: (Math.trunc(baseSeed) ^ hashString32(key)) >>> 0 },
      );
      reconnectBackoffs.set(key, backoff);
    }
    return backoff;
  };

  const clearReconnect = (key: string): void => {
    reconnectAtMs.delete(key);
    const timer = reconnectTimers.get(key);
    if (timer !== undefined) {
      clearTimeout(timer);
      reconnectTimers.delete(key);
    }
  };

  const clearAllReconnectState = (resetBackoffs: boolean): void => {
    for (const timer of reconnectTimers.values()) clearTimeout(timer);
    reconnectTimers.clear();
    reconnectAtMs.clear();
    lastCountdownBucket = null;
    if (resetBackoffs) {
      reconnectBackoffs.clear();
      fallback.reset();
    }
  };

  const hasPendingOrOpenSockets = (): boolean =>
    presenceSocket !== null || shards.size > 0 || reconnectAtMs.size > 0;

  const hasAnyOpenSocket = (): boolean => {
    if (presenceSocket?.isOpen()) return true;
    for (const conn of shards.values()) {
      if (conn.socket.isOpen()) return true;
    }
    return false;
  };

  const syncLinkConnected = (): void => {
    linkTracker.setConnected(hasAnyOpenSocket());
  };

  const earliestReconnectDeadline = (): number | null => {
    let earliest: number | null = null;
    for (const deadline of reconnectAtMs.values()) {
      if (earliest === null || deadline < earliest) earliest = deadline;
    }
    return earliest;
  };

  const maxReconnectAttempt = (): number => {
    let maxAttempt = 0;
    for (const backoff of reconnectBackoffs.values()) {
      if (backoff.attempts > maxAttempt) maxAttempt = backoff.attempts;
    }
    return maxAttempt;
  };

  const emitStatus = (): void => {
    if (!safeOpts.onStatusChange) return;
    try {
      safeOpts.onStatusChange(buildStatus());
    } catch {
      // Isolate user listener throws.
    }
  };

  const buildVisibleActors = (): RemoteExplorerActor[] => {
    const out: RemoteExplorerActor[] = [];
    for (const actor of remotePeers.values()) {
      if (hideAgents && actor.actorKind === 'agent') continue;
      out.push(actor);
      if (out.length >= MAX_REMOTE_ACTORS) break;
    }
    return out;
  };

  const emitAvatars = (): void => {
    if (!safeOpts.onAvatarsChange) return;
    try {
      safeOpts.onAvatarsChange({
        ringKey,
        hideAgents,
        actors: buildVisibleActors(),
      });
    } catch {
      // Isolate avatar listener throws.
    }
  };

  const buildStatus = (): LivePresenceStatus => {
    let connectedShards = 0;
    for (const conn of shards.values()) {
      if (conn.socket.isOpen()) connectedShards++;
    }
    let nearbyHumans = 0;
    let nearbyAgents = 0;
    for (const peer of remotePeers.values()) {
      if (peer.actorKind === 'agent') {
        if (!hideAgents) nearbyAgents++;
      } else {
        nearbyHumans++;
      }
    }
    const now = nowMs();
    const minDeadline = sharedMode && !stopped ? earliestReconnectDeadline() : null;
    const reconnecting = minDeadline !== null;
    const reconnectInMs = minDeadline !== null ? Math.max(0, Math.round(minDeadline - now)) : null;
    return {
      active: !stopped,
      sharedMode,
      ringKey,
      visibility,
      hideAgents,
      activeRegion,
      neighborRegions,
      connectedShards,
      presenceConnected: presenceSocket?.isOpen() ?? false,
      nearbyHumans,
      nearbyAgents,
      ringHumans,
      ringAgents: hideAgents ? 0 : ringAgents,
      idling,
      linkQuality: linkTracker.getSnapshot(),
      reconnecting,
      reconnectInMs,
      reconnectAttempt: maxReconnectAttempt(),
      unavailable: fallback.unavailable,
    };
  };

  const ingestRemotePacket = (packet: PosePacket | null): void => {
    if (!packet || stopped) return;
    if (packet.entityId === localEntityId) return;
    const now = nowMs();
    const pos = posePacketToRingPos(packet, circumferenceM);
    const actor: RemoteExplorerActor = {
      entityId: packet.entityId,
      actorKind: packet.actorKind,
      mode: packet.mode,
      emote: packet.emote,
      pos,
      yaw: packet.yaw,
      pitch: packet.pitch,
      vx: packet.vx,
      vy: packet.vy,
      vz: packet.vz,
      rs: packet.rs,
      ru: packet.ru,
      lastSeenMs: now,
    };
    if (!remotePeers.has(packet.entityId) && remotePeers.size >= MAX_REMOTE_PEERS) {
      let oldestId: number | null = null;
      let oldestMs = Number.POSITIVE_INFINITY;
      for (const [id, existing] of remotePeers) {
        if (existing.lastSeenMs < oldestMs) {
          oldestMs = existing.lastSeenMs;
          oldestId = id;
        }
      }
      if (oldestId !== null) remotePeers.delete(oldestId);
    }
    remotePeers.set(packet.entityId, actor);
    emitAvatars();
    emitStatus();
  };

  const handleShardJson = (msg: unknown): void => {
    if (!msg || typeof msg !== 'object' || Array.isArray(msg) || stopped) return;
    const m = msg as Record<string, unknown>;
    const msgType = own(m, 'type');
    if (msgType === 'pong') {
      const rawTs = own(m, 'ts');
      const sentAt =
        typeof rawTs === 'number' && Number.isFinite(rawTs)
          ? rawTs
          : pendingPing?.source === 'shard'
            ? pendingPing.sentAtMs
            : undefined;
      if (sentAt !== undefined) {
        const rawRtt = nowMs() - sentAt;
        if (pendingPing?.source === 'shard') pendingPing = null;
        if (Number.isFinite(rawRtt) && rawRtt >= 0 && rawRtt <= MAX_RTT_SAMPLE_MS) {
          linkTracker.recordSample(rawRtt);
          emitStatus();
        }
      }
      return;
    }
    if (msgType === 'pose') {
      const nestedPose = own(m, 'pose');
      ingestRemotePacket(posePacketFromJson(nestedPose ?? m));
      return;
    }
    const entityId = own(m, 'entityId');
    if ((msgType === 'peer_left' || msgType === 'leave') && Number.isInteger(entityId)) {
      if (remotePeers.delete(entityId as number)) {
        emitAvatars();
        emitStatus();
      }
    }
  };

  const handlePresenceJson = (msg: unknown): void => {
    if (!msg || typeof msg !== 'object' || Array.isArray(msg) || stopped) return;
    const m = msg as Record<string, unknown>;
    const msgType = own(m, 'type');
    if (msgType === 'pong' || msgType === 'heartbeat_ack') {
      const rawTs = own(m, 'ts');
      const sentAt =
        typeof rawTs === 'number' && Number.isFinite(rawTs)
          ? rawTs
          : msgType === 'heartbeat_ack'
            ? (pendingHeartbeatSentMs ?? undefined)
            : pendingPing?.source === 'presence'
              ? pendingPing.sentAtMs
              : undefined;
      if (sentAt !== undefined) {
        const rawRtt = nowMs() - sentAt;
        if (msgType === 'heartbeat_ack') pendingHeartbeatSentMs = null;
        if (pendingPing?.source === 'presence') pendingPing = null;
        if (Number.isFinite(rawRtt) && rawRtt >= 0 && rawRtt <= MAX_RTT_SAMPLE_MS) {
          linkTracker.recordSample(rawRtt);
          emitStatus();
        }
      }
      return;
    }
    if (msgType === 'summary' || msgType === 'constellation') {
      const rawHumans = own(m, 'humanCount');
      if (typeof rawHumans === 'number' && Number.isFinite(rawHumans) && rawHumans >= 0) {
        ringHumans = Math.min(MAX_RING_COUNT, Math.floor(rawHumans));
      }
      const rawAgents = own(m, 'agentCount');
      if (typeof rawAgents === 'number' && Number.isFinite(rawAgents) && rawAgents >= 0) {
        ringAgents = Math.min(MAX_RING_COUNT, Math.floor(rawAgents));
      }
      const rawTs = own(m, 'ts');
      if (
        typeof rawTs === 'number' &&
        Number.isFinite(rawTs) &&
        pendingHeartbeatSentMs !== null &&
        rawTs === pendingHeartbeatSentMs
      ) {
        const rawRtt = nowMs() - rawTs;
        pendingHeartbeatSentMs = null;
        if (Number.isFinite(rawRtt) && rawRtt >= 0 && rawRtt <= MAX_RTT_SAMPLE_MS) {
          linkTracker.recordSample(rawRtt);
        }
      }
      emitStatus();
    }
  };

  const scheduleReconnect = (key: string, retryFn: (now: number) => void): void => {
    if (stopped || !sharedMode || !ringKey || isOffline() || fallback.isKeyPaused(key)) return;
    const delayMs = clampReconnectDelayMs(getBackoff(key).nextDelayMs());
    reconnectAtMs.set(key, nowMs() + delayMs);
    const prev = reconnectTimers.get(key);
    if (prev !== undefined) clearTimeout(prev);
    reconnectTimers.set(
      key,
      setTimeout(() => {
        reconnectTimers.delete(key);
        if (stopped || !sharedMode || !ringKey || isOffline()) return;
        const currentNow = nowMs();
        const deadline = reconnectAtMs.get(key);
        if (deadline === undefined || currentNow < deadline) return;
        reconnectAtMs.delete(key);
        retryFn(currentNow);
        emitStatus();
      }, delayMs),
    );
  };

  const handleSocketFailure = (
    key: string,
    wasOpened: boolean,
    retryFn: (now: number) => void,
  ): void => {
    syncLinkConnected();
    const fb = fallback.recordFailure(key, wasOpened, hasPendingOrOpenSockets());
    if (fb.becameUnavailable) clearAllReconnectState(false);
    else if (!fb.pausedKey) scheduleReconnect(key, retryFn);
    emitStatus();
  };

  const reportWsFailure = (
    ch: WsChannelKind,
    info?: { code: number; wasClean: boolean },
    key = PRESENCE_KEY,
  ) => {
    if (stopped || isOffline()) return;
    const retries = getBackoff(key).attempts;
    if (info) wsTelemetry.reportClose(ch, info.code, info.wasClean, retries);
    else wsTelemetry.reportError(ch, retries);
  };

  const ensurePresenceSocket = (now: number): void => {
    if (stopped || !sharedMode || !ringKey || !createSocket || isOffline()) return;
    if (presenceSocket || fallback.isKeyPaused(PRESENCE_KEY)) return;
    const retryAt = reconnectAtMs.get(PRESENCE_KEY);
    if (retryAt !== undefined) {
      if (now < retryAt) return;
      clearReconnect(PRESENCE_KEY);
    }
    const url = buildRingPresenceWsUrl(origin, ringKey);
    const onPresenceFail = (wasOpened: boolean): void => {
      presenceSocket = null;
      if (pendingPing?.source === 'presence') pendingPing = null;
      pendingHeartbeatSentMs = null;
      handleSocketFailure(PRESENCE_KEY, wasOpened, ensurePresenceSocket);
    };
    let opened = false;
    try {
      presenceSocket = openManagedSocket(url, createSocket, {
        reconnectBackoff: getBackoff(PRESENCE_KEY),
        onOpen: (sock) => {
          opened = true;
          presenceSocket = sock;
          clearReconnect(PRESENCE_KEY);
          getBackoff(PRESENCE_KEY).reset();
          fallback.recordOpen(PRESENCE_KEY);
          syncLinkConnected();
          sock.sendJson({
            type: 'hello',
            entityId: localEntityId,
            actorKind: 'human',
            visibility,
            hideAgents,
          });
          emitStatus();
        },
        onJson: handlePresenceJson,
        onError: () => reportWsFailure('presence'),
        onClose: (info) => {
          reportWsFailure('presence', info);
          onPresenceFail(opened);
        },
      });
    } catch {
      reportWsFailure('presence', { code: 1006, wasClean: false });
      onPresenceFail(false);
    }
  };

  const forward = safeOpts.onShardEvent ?? ((event: ShardEvent) => regionRefresh.receive(event));
  const closed = (coord: SharedWorldRegionCoord) =>
    forward({ ...coord, ringKey, type: 'link', open: false });
  const openShard = (coord: SharedWorldRegionCoord, readOnly: boolean): ShardConnection | null => {
    if (stopped || !sharedMode || !ringKey || !createSocket || isOffline()) return null;
    const key = regionKey(coord);
    if (fallback.isKeyPaused(key)) return null;
    const url = buildRegionShardWsUrl(origin, ringKey, coord, { readOnly, hideAgents });
    const retryShard = (currentNow: number): void => {
      if (lastKnownPos) syncRegionSockets(lastKnownPos, currentNow);
    };
    let opened = false;
    let socket: ManagedSocket;
    try {
      socket = openManagedSocket(url, createSocket, {
        reconnectBackoff: getBackoff(key),
        onOpen: (sock) => {
          opened = true;
          clearReconnect(key);
          getBackoff(key).reset();
          fallback.recordOpen(key);
          if (!shards.has(key)) shards.set(key, { key, coord, readOnly, socket: sock });
          syncLinkConnected();
          sock.sendJson({
            type: 'subscribe',
            entityId: localEntityId,
            actorKind: 'human',
            readOnly,
            visibility,
            hideAgents,
          });
          forward({ ...coord, ringKey, type: 'link', open: true });
          // Re-announce local host pose immediately after a writable shard connects/reconnects in public mode.
          if (visibility === 'public' && !readOnly) {
            forceImmediatePose = true;
            lastPoseSentMs = -1;
            const latest =
              lastLocalSample ?? (lastKnownPos ? { pos: lastKnownPos, yaw: 0, pitch: 0 } : null);
            if (latest) maybeSendPose(latest, nowMs());
          }
          emitStatus();
        },
        onBinary: (bytes) => {
          ingestRemotePacket(decodePosePacket(bytes));
        },
        onJson: (msg) => {
          if (shards.get(key)?.socket !== socket) return;
          const change = parseRegionChange({ ...coord, ringKey }, msg);
          if (change) forward(change);
          else handleShardJson(msg);
        },
        onError: () => reportWsFailure('shard', undefined, key),
        onClose: (info) => {
          const current = shards.get(key);
          if (current?.socket === socket) {
            shards.delete(key);
            if (opened) closed(coord);
            reportWsFailure('shard', info, key);
            if (pendingPing?.source === 'shard' && pendingPing.shardKey === key) {
              pendingPing = null;
            }
            handleSocketFailure(key, opened, retryShard);
          }
        },
      });
    } catch {
      reportWsFailure('shard', { code: 1006, wasClean: false }, key);
      handleSocketFailure(key, false, retryShard);
      return null;
    }
    const conn: ShardConnection = { key, coord, readOnly, socket };
    shards.set(key, conn);
    return conn;
  };

  const syncRegionSockets = (pos: RingPos, now: number): void => {
    if (stopped || !sharedMode || !ringKey || circumferenceM <= 0 || !createSocket || isOffline()) {
      return;
    }
    if (fallback.unavailable) return;
    const active = regionCoordForPos(pos, circumferenceM);
    const all = neighborRegionCoords(pos, circumferenceM, borderMarginM);
    const activeKey = regionKey(active);
    const desiredKeys = new Set<string>();
    const nextNeighbors: SharedWorldRegionCoord[] = [];

    for (const c of all) {
      const k = regionKey(c);
      desiredKeys.add(k);
      if (k !== activeKey) nextNeighbors.push(c);
    }

    // Close exited shards cleanly and discard any pending backoff for left regions.
    for (const [key, conn] of shards) {
      if (!desiredKeys.has(key)) {
        shards.delete(key);
        closed(conn.coord);
        clearReconnect(key);
        reconnectBackoffs.delete(key);
        fallback.clearKey(key);
        if (pendingPing?.source === 'shard' && pendingPing.shardKey === key) {
          pendingPing = null;
        }
        conn.socket.close();
      }
    }
    for (const key of [...reconnectAtMs.keys()]) {
      if (key !== PRESENCE_KEY && !desiredKeys.has(key)) {
        clearReconnect(key);
        reconnectBackoffs.delete(key);
        fallback.clearKey(key);
      }
    }

    // Open or promote active shard (read/write) + open up to 3 border neighbors (read-only).
    for (const c of all) {
      const k = regionKey(c);
      const wantReadOnly = k !== activeKey;
      const existing = shards.get(k);
      if (!existing) {
        if (fallback.isKeyPaused(k)) continue;
        const retryAt = reconnectAtMs.get(k);
        if (retryAt !== undefined) {
          if (now < retryAt) continue;
          clearReconnect(k);
        }
        openShard(c, wantReadOnly);
      } else if (existing.readOnly !== wantReadOnly) {
        // Re-notify role transition (border neighbor promoted to active shard or vice versa).
        existing.readOnly = wantReadOnly;
        existing.socket.sendJson({
          type: 'subscribe',
          entityId: localEntityId,
          actorKind: 'human',
          readOnly: wantReadOnly,
          visibility,
          hideAgents,
        });
      }
    }

    activeRegion = active;
    neighborRegions = nextNeighbors;
  };

  const closeAllSockets = (): void => {
    if (presenceSocket) {
      const s = presenceSocket;
      presenceSocket = null;
      s.close();
    }
    for (const conn of shards.values()) {
      shards.delete(conn.key);
      closed(conn.coord);
      conn.socket.close();
    }
    shards.clear();
    activeRegion = null;
    neighborRegions = [];
  };

  const pruneStalePeers = (now: number): void => {
    let removed = false;
    for (const [id, peer] of remotePeers) {
      if (now - peer.lastSeenMs > stalePeerMs) {
        remotePeers.delete(id);
        removed = true;
      }
    }
    if (removed) {
      emitAvatars();
      emitStatus();
    }
  };

  const detectMovement = (sample: LocalExplorerSample, now: number): boolean => {
    const speedMps = Math.hypot(sample.vx ?? 0, sample.vy ?? 0, sample.vz ?? 0);
    if (speedMps >= IDLE_POS_EPS_M) {
      lastMovementMs = now;
      lastLocalSample = { pos: { ...sample.pos }, yaw: sample.yaw, pitch: sample.pitch };
      return true;
    }
    if (!lastLocalSample) {
      lastMovementMs = now;
      lastLocalSample = { pos: { ...sample.pos }, yaw: sample.yaw, pitch: sample.pitch };
      return true;
    }
    const ds = Math.abs(deltaPosS(lastLocalSample.pos, sample.pos, circumferenceM));
    const du = Math.abs(sample.pos.u - lastLocalSample.pos.u);
    const dh = Math.abs(sample.pos.h - lastLocalSample.pos.h);
    const dyaw = Math.abs((Number.isFinite(sample.yaw) ? sample.yaw : 0) - lastLocalSample.yaw);
    const dpitch = Math.abs(
      (Number.isFinite(sample.pitch) ? sample.pitch : 0) - lastLocalSample.pitch,
    );
    if (
      !Number.isFinite(ds) ||
      ds >= IDLE_POS_EPS_M ||
      du >= IDLE_POS_EPS_M ||
      dh >= IDLE_POS_EPS_M ||
      dyaw >= IDLE_ANGLE_EPS_RAD ||
      dpitch >= IDLE_ANGLE_EPS_RAD
    ) {
      lastMovementMs = now;
      lastLocalSample = {
        pos: { ...sample.pos },
        yaw: Number.isFinite(sample.yaw) ? sample.yaw : 0,
        pitch: Number.isFinite(sample.pitch) ? sample.pitch : 0,
      };
      return true;
    }
    return now - lastMovementMs < idleThresholdMs;
  };

  const maybeSendHeartbeat = (sample: LocalExplorerSample, now: number): void => {
    if (!presenceSocket?.isOpen()) return;
    if (lastHeartbeatSentMs >= 0 && now - lastHeartbeatSentMs < heartbeatIntervalMs) return;
    lastHeartbeatSentMs = now;
    pendingHeartbeatSentMs = now;
    const coord = regionCoordForPos(sample.pos, circumferenceM);
    // In `'stealth'` mode send only privacy-safe stealth state (no exact position broadcast).
    presenceSocket.sendJson({
      type: 'heartbeat',
      entityId: localEntityId,
      actorKind: 'human',
      visibility,
      activity: sample.mode ?? 'walk',
      ts: now,
      ...(visibility === 'public' ? { rs: coord.rs, ru: coord.ru } : {}),
    });
  };

  const maybeSendPingProbe = (now: number): void => {
    if (pendingPing !== null) {
      if (now - pendingPing.sentAtMs >= pingTimeoutMs) {
        pendingPing = null;
        linkTracker.recordTimeout();
        emitStatus();
      } else {
        return;
      }
    }
    if (lastPingSentMs >= 0 && now - lastPingSentMs < pingIntervalMs) return;

    const activeConn = activeRegion ? shards.get(regionKey(activeRegion)) : undefined;
    if (activeConn?.socket.isOpen()) {
      activeConn.socket.sendJson({ type: 'ping', ts: now });
      pendingPing = { sentAtMs: now, source: 'shard', shardKey: activeConn.key };
      lastPingSentMs = now;
      return;
    }
    if (presenceSocket?.isOpen()) {
      presenceSocket.sendJson({ type: 'ping', ts: now });
      pendingPing = { sentAtMs: now, source: 'presence' };
      lastPingSentMs = now;
    }
  };

  const maybeSendPose = (sample: LocalExplorerSample, now: number): void => {
    // Enforce `'stealth'` privacy default: never transmit live pose until explicitly `'public'`.
    if (visibility !== 'public') {
      idling = true;
      forceImmediatePose = false;
      return;
    }
    const mode: PresenceMoveMode = sample.mode ?? 'walk';
    const moving = detectMovement(sample, now);
    idling = !moving;
    const intervalMs = poseSendIntervalMs(mode, moving);
    if (!forceImmediatePose) {
      if (!Number.isFinite(intervalMs)) return;
      if (lastPoseSentMs >= 0 && now - lastPoseSentMs < intervalMs) return;
    }
    if (!activeRegion) return;
    const conn = shards.get(regionKey(activeRegion));
    if (!conn || conn.readOnly || !conn.socket.isOpen()) return;

    const local = ringPosToRegionLocal(sample.pos, circumferenceM);
    const simTick =
      typeof sample.simTick === 'number' && Number.isFinite(sample.simTick)
        ? Math.max(0, Math.floor(sample.simTick)) >>> 0
        : Math.max(0, Math.floor(now / 16)) >>> 0;
    try {
      encodePosePacket(
        {
          actorKind: 'human',
          mode,
          emote: sample.emote ?? 'none',
          entityId: localEntityId,
          simTick,
          rs: local.rs,
          ru: local.ru,
          sRegionM: local.sRegionM,
          uRegionM: local.uRegionM,
          h: sample.pos.h,
          yaw: Number.isFinite(sample.yaw) ? sample.yaw : 0,
          pitch: Number.isFinite(sample.pitch) ? sample.pitch : 0,
          vx: Number.isFinite(sample.vx) ? (sample.vx as number) : 0,
          vy: Number.isFinite(sample.vy) ? (sample.vy as number) : 0,
          vz: Number.isFinite(sample.vz) ? (sample.vz as number) : 0,
        },
        poseScratch,
      );
    } catch {
      return;
    }
    conn.socket.sendBinary(poseScratch);
    lastPoseSentMs = now;
    forceImmediatePose = false;
  };

  return {
    status: buildStatus,
    actors: buildVisibleActors,

    setVisibility(next: LivePresenceVisibility): void {
      if (stopped) return;
      const sanitized: LivePresenceVisibility = next === 'public' ? 'public' : 'stealth';
      if (sanitized === visibility) return;
      visibility = sanitized;
      lastPoseSentMs = -1;
      lastHeartbeatSentMs = -1;
      forceImmediatePose = visibility === 'public';
      presenceSocket?.sendJson({
        type: 'visibility',
        entityId: localEntityId,
        visibility,
      });
      for (const conn of shards.values()) {
        conn.socket.sendJson({
          type: 'visibility',
          entityId: localEntityId,
          visibility,
        });
      }
      if (visibility === 'public') {
        const latest =
          lastLocalSample ?? (lastKnownPos ? { pos: lastKnownPos, yaw: 0, pitch: 0 } : null);
        if (latest) {
          maybeSendPose(latest, nowMs());
        }
      }
      emitStatus();
    },

    setHideAgents(hide: boolean): void {
      if (stopped) return;
      const next = hide === true;
      if (next === hideAgents) return;
      hideAgents = next;
      presenceSocket?.sendJson({ type: 'set_hide_agents', hideAgents });
      for (const conn of shards.values()) {
        conn.socket.sendJson({ type: 'set_hide_agents', hideAgents });
      }
      emitAvatars();
      emitStatus();
    },

    setRing(nextRingKey: string, nextCircumferenceM: number): void {
      if (stopped) return;
      const cleanKey = typeof nextRingKey === 'string' ? nextRingKey : '';
      const cleanC =
        Number.isFinite(nextCircumferenceM) && nextCircumferenceM > 0 ? nextCircumferenceM : 0;
      if (cleanKey === ringKey && cleanC === circumferenceM) return;
      closeAllSockets();
      clearAllReconnectState(true);
      linkTracker.reset(false);
      remotePeers.clear();
      ringHumans = 0;
      ringAgents = 0;
      lastPoseSentMs = -1;
      lastHeartbeatSentMs = -1;
      lastPingSentMs = -1;
      pendingHeartbeatSentMs = null;
      pendingPing = null;
      lastLocalSample = null;
      lastKnownPos = null;
      ringKey = cleanKey;
      circumferenceM = cleanC;
      emitAvatars();
      emitStatus();
    },

    handleWakeup(): void {
      if (stopped || !sharedMode || !ringKey || circumferenceM <= 0) return;
      if (!isNavigatorOnline()) return;
      browserOffline = false;
      const now = nowMs();
      clearAllReconnectState(true);
      pendingPing = null;
      pendingHeartbeatSentMs = null;
      lastPingSentMs = -1;
      if (visibility === 'public') forceImmediatePose = true;
      ensurePresenceSocket(now);
      if (lastKnownPos) {
        syncRegionSockets(lastKnownPos, now);
      }
      maybeSendPingProbe(now);
      emitStatus();
    },

    handleOffline(): void {
      if (stopped || !sharedMode) return;
      browserOffline = true;
      clearAllReconnectState(false);
      pendingPing = null;
      pendingHeartbeatSentMs = null;
      closeAllSockets();
      linkTracker.setConnected(false);
      emitStatus();
    },

    tick(explicitSample?: LocalExplorerSample | null): void {
      if (stopped) return;
      const now = nowMs();
      pruneStalePeers(now);
      if (!sharedMode || !ringKey || circumferenceM <= 0) return;
      let sample: LocalExplorerSample | null = null;
      if (explicitSample !== undefined) {
        sample =
          explicitSample && typeof explicitSample === 'object' && !Array.isArray(explicitSample)
            ? explicitSample
            : null;
      } else if (safeOpts.readSample) {
        try {
          const read = safeOpts.readSample();
          sample = read && typeof read === 'object' && !Array.isArray(read) ? read : null;
        } catch {
          sample = null;
        }
      }
      if (!sample || !isValidPos(sample.pos)) return;
      lastKnownPos = { ...sample.pos };
      ensurePresenceSocket(now);
      syncRegionSockets(sample.pos, now);
      maybeSendHeartbeat(sample, now);
      maybeSendPingProbe(now);
      maybeSendPose(sample, now);
      const minDeadline = earliestReconnectDeadline();
      const countdownBucket =
        minDeadline !== null ? Math.ceil(Math.max(0, minDeadline - now) / 100) : null;
      if (countdownBucket !== lastCountdownBucket) {
        lastCountdownBucket = countdownBucket;
        emitStatus();
      }
    },

    stop(): void {
      if (stopped) return;
      stopped = true;
      clearAllReconnectState(true);
      pendingPing = null;
      pendingHeartbeatSentMs = null;
      linkTracker.reset(false);
      closeAllSockets();
      remotePeers.clear();
      ringHumans = 0;
      ringAgents = 0;
      emitAvatars();
      emitStatus();
    },
  };
}
