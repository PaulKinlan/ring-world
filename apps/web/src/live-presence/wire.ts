// Phase-2 live-presence 44-byte binary pose codec & `@arcward/transport` `WebSocketDoAdapter` bridge.
// Mirrors `docs/design/37-mcp-webmcp-and-shared-worlds.md`, `docs/design/65-client-first-layering-and-transport.md`,
// and `@arcward/transport` `presence-wire.ts` (`POSE_PACKET_BYTES = 44`, little-endian, naturally aligned).
import { floorMod, type RingPos, TILE_BASE_M } from '@arcward/core';
import {
  createWebSocketDoAdapter,
  type LinkQualityOptions,
  type LinkQualityTracker,
  type ReconnectBackoff,
  type ReconnectBackoffConfig,
  type TransportAdapter,
  type WebSocketLike as TransportWebSocketLike,
  type WebSocketDoAdapterOptions,
  WS_READY_CONNECTING,
  WS_READY_OPEN,
} from '@arcward/transport';
import { SHARED_WORLD_REGION_EDGE_M, type SharedWorldRegionCoord } from '../shared-world/types.ts';

export const POSE_PACKET_BYTES = 44;
export const POSE_PACKET_VERSION = 1;
export const MAX_WS_PAYLOAD_BYTES = 64 * 1024;

export type PresenceActorKind = 'human' | 'agent';
export type PresenceMoveMode = 'walk' | 'glide' | 'fly' | 'flycycle' | 'ship';
export type PresenceEmote = 'none' | 'wave' | 'beacon' | 'survey' | 'cairn';

export interface PosePacket {
  readonly version?: number;
  readonly actorKind: PresenceActorKind;
  readonly mode: PresenceMoveMode;
  readonly emote: PresenceEmote;
  readonly entityId: number;
  readonly simTick: number;
  readonly rs: number;
  readonly ru: number;
  readonly sRegionM: number;
  readonly uRegionM: number;
  readonly h: number;
  readonly yaw: number;
  readonly pitch: number;
  readonly vx: number;
  readonly vy: number;
  readonly vz: number;
}

const MODE_TO_CODE: Readonly<Record<PresenceMoveMode, number>> = {
  walk: 0,
  glide: 1,
  fly: 2,
  flycycle: 3,
  ship: 4,
};

const CODE_TO_MODE: readonly PresenceMoveMode[] = ['walk', 'glide', 'fly', 'flycycle', 'ship'];

const EMOTE_TO_CODE: Readonly<Record<PresenceEmote, number>> = {
  none: 0,
  wave: 1,
  beacon: 2,
  survey: 3,
  cairn: 4,
};

const CODE_TO_EMOTE: readonly PresenceEmote[] = ['none', 'wave', 'beacon', 'survey', 'cairn'];

const ANGLE_QUANT_SCALE = 10_000;
const VEL_QUANT_SCALE = 100;
const I16_MAX = 32_767;
const I32_MIN = -0x80000000;
const I32_MAX = 0x7fffffff;
const F32_MAX = 3.4028234663852886e38;

function own(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function quantizeI16(value: number, scale: number): number {
  const scaled = Math.round(value * scale);
  if (scaled >= I16_MAX) return I16_MAX;
  if (scaled <= -I16_MAX) return -I16_MAX;
  return scaled === 0 ? 0 : scaled;
}

function unzero(v: number): number {
  return v === 0 ? 0 : v;
}

function isFiniteF32(v: number): boolean {
  return Number.isFinite(v) && Math.abs(v) <= F32_MAX;
}

/**
 * Encodes a `PosePacket` into an exact 44-byte little-endian binary frame.
 * Throws `RangeError` on invalid enums, non-finite coordinates, or out-of-range fields.
 */
export function encodePosePacket(
  packet: Readonly<PosePacket>,
  target?: Uint8Array,
  byteOffset = 0,
): Uint8Array {
  if (!packet || typeof packet !== 'object' || Array.isArray(packet)) {
    throw new RangeError('encodePosePacket: packet is required');
  }
  const ver = packet.version ?? POSE_PACKET_VERSION;
  if (ver !== POSE_PACKET_VERSION) {
    throw new RangeError(`encodePosePacket: unsupported version ${String(ver)}`);
  }
  if (packet.actorKind !== 'human' && packet.actorKind !== 'agent') {
    throw new RangeError(`encodePosePacket: invalid actorKind ${String(packet.actorKind)}`);
  }
  if (!Object.hasOwn(MODE_TO_CODE, packet.mode)) {
    throw new RangeError(`encodePosePacket: invalid mode ${String(packet.mode)}`);
  }
  if (!Object.hasOwn(EMOTE_TO_CODE, packet.emote)) {
    throw new RangeError(`encodePosePacket: invalid emote ${String(packet.emote)}`);
  }
  if (!Number.isInteger(packet.entityId) || packet.entityId < 0 || packet.entityId > 0xffff) {
    throw new RangeError(`encodePosePacket: entityId out of range (${packet.entityId})`);
  }
  if (!Number.isInteger(packet.simTick) || packet.simTick < 0 || packet.simTick > 0xffffffff) {
    throw new RangeError(`encodePosePacket: simTick out of range (${packet.simTick})`);
  }
  if (!Number.isInteger(packet.rs) || packet.rs < -0x80000000 || packet.rs > 0x7fffffff) {
    throw new RangeError(`encodePosePacket: rs out of i32 range (${packet.rs})`);
  }
  if (!Number.isInteger(packet.ru) || packet.ru < -0x80000000 || packet.ru > 0x7fffffff) {
    throw new RangeError(`encodePosePacket: ru out of i32 range (${packet.ru})`);
  }
  if (
    !Number.isFinite(packet.sRegionM) ||
    !isFiniteF32(packet.uRegionM) ||
    !isFiniteF32(packet.h) ||
    !Number.isFinite(packet.yaw) ||
    !Number.isFinite(packet.pitch) ||
    !Number.isFinite(packet.vx) ||
    !Number.isFinite(packet.vy) ||
    !Number.isFinite(packet.vz)
  ) {
    throw new RangeError('encodePosePacket: non-finite or overflow coordinate/velocity');
  }

  const out = target ?? new Uint8Array(POSE_PACKET_BYTES);
  if (
    !(out instanceof Uint8Array) ||
    !Number.isInteger(byteOffset) ||
    byteOffset < 0 ||
    byteOffset + POSE_PACKET_BYTES > out.byteLength
  ) {
    throw new RangeError('encodePosePacket: target buffer too small');
  }

  const view = new DataView(out.buffer, out.byteOffset + byteOffset, POSE_PACKET_BYTES);
  const modeCode = MODE_TO_CODE[packet.mode];
  const actorBit = packet.actorKind === 'agent' ? 1 : 0;
  const header = (ver & 0x0f) | ((actorBit & 0x01) << 4) | ((modeCode & 0x07) << 5);

  view.setUint8(0, header);
  view.setUint8(1, EMOTE_TO_CODE[packet.emote]);
  view.setUint16(2, packet.entityId, true);
  view.setUint32(4, packet.simTick >>> 0, true);
  view.setFloat64(8, unzero(packet.sRegionM), true);
  view.setFloat32(16, unzero(packet.uRegionM), true);
  view.setFloat32(20, unzero(packet.h), true);
  view.setInt16(24, quantizeI16(packet.yaw, ANGLE_QUANT_SCALE), true);
  view.setInt16(26, quantizeI16(packet.pitch, ANGLE_QUANT_SCALE), true);
  view.setInt16(28, quantizeI16(packet.vx, VEL_QUANT_SCALE), true);
  view.setInt16(30, quantizeI16(packet.vy, VEL_QUANT_SCALE), true);
  view.setInt16(32, quantizeI16(packet.vz, VEL_QUANT_SCALE), true);
  view.setUint16(34, 0, true);
  view.setInt32(36, packet.rs | 0, true);
  view.setInt32(40, packet.ru | 0, true);
  return out;
}

/**
 * Decodes a 44-byte little-endian binary pose packet. Returns `null` on malformed,
 * truncated, unsupported-version, invalid-enum, or non-finite frames.
 */
export function decodePosePacket(
  input: Uint8Array | ArrayBuffer,
  byteOffset = 0,
): PosePacket | null {
  if (!(input instanceof Uint8Array) && !(input instanceof ArrayBuffer)) {
    return null;
  }
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (
    !Number.isInteger(byteOffset) ||
    byteOffset < 0 ||
    bytes.byteLength - byteOffset < POSE_PACKET_BYTES
  ) {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset + byteOffset, POSE_PACKET_BYTES);
  const header = view.getUint8(0);
  const version = header & 0x0f;
  if (version !== POSE_PACKET_VERSION) return null;

  const actorKind: PresenceActorKind = ((header >>> 4) & 0x01) === 1 ? 'agent' : 'human';
  const mode = CODE_TO_MODE[(header >>> 5) & 0x07];
  const emote = CODE_TO_EMOTE[view.getUint8(1)];
  if (!mode || !emote) return null;

  const entityId = view.getUint16(2, true);
  const simTick = view.getUint32(4, true);
  const sRegionM = view.getFloat64(8, true);
  const uRegionM = view.getFloat32(16, true);
  const h = view.getFloat32(20, true);
  if (!Number.isFinite(sRegionM) || !Number.isFinite(uRegionM) || !Number.isFinite(h)) {
    return null;
  }

  const yaw = unzero(view.getInt16(24, true) / ANGLE_QUANT_SCALE);
  const pitch = unzero(view.getInt16(26, true) / ANGLE_QUANT_SCALE);
  const vx = unzero(view.getInt16(28, true) / VEL_QUANT_SCALE);
  const vy = unzero(view.getInt16(30, true) / VEL_QUANT_SCALE);
  const vz = unzero(view.getInt16(32, true) / VEL_QUANT_SCALE);
  const rs = view.getInt32(36, true);
  const ru = view.getInt32(40, true);

  return {
    version,
    actorKind,
    mode,
    emote,
    entityId,
    simTick,
    rs,
    ru,
    sRegionM: unzero(sRegionM),
    uRegionM: unzero(uRegionM),
    h: unzero(h),
    yaw,
    pitch,
    vx,
    vy,
    vz,
  };
}

/** Parses a JSON pose debug mirror (`{ type: 'pose', ... }`) into a validated `PosePacket`. */
export function posePacketFromJson(raw: unknown): PosePacket | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const rawActorKind = own(r, 'actorKind');
  const rawMode = own(r, 'mode');
  const rawEmote = own(r, 'emote');
  const actorKind = rawActorKind === 'agent' ? 'agent' : rawActorKind === 'human' ? 'human' : null;
  const mode =
    typeof rawMode === 'string' && Object.hasOwn(MODE_TO_CODE, rawMode)
      ? (rawMode as PresenceMoveMode)
      : null;
  const emote =
    rawEmote === undefined
      ? 'none'
      : typeof rawEmote === 'string' && Object.hasOwn(EMOTE_TO_CODE, rawEmote)
        ? (rawEmote as PresenceEmote)
        : null;
  if (!actorKind || !mode || !emote) return null;

  const entityId = own(r, 'entityId');
  const simTick = own(r, 'simTick') ?? 0;
  const rs = own(r, 'rs') ?? 0;
  const ru = own(r, 'ru') ?? 0;
  const sRegionM = own(r, 'sRegionM');
  const uRegionM = own(r, 'uRegionM');
  const h = own(r, 'h');
  const yaw = own(r, 'yaw') ?? 0;
  const pitch = own(r, 'pitch') ?? 0;
  const vx = own(r, 'vx') ?? 0;
  const vy = own(r, 'vy') ?? 0;
  const vz = own(r, 'vz') ?? 0;

  if (
    typeof entityId !== 'number' ||
    !Number.isInteger(entityId) ||
    entityId < 0 ||
    entityId > 0xffff ||
    typeof simTick !== 'number' ||
    !Number.isInteger(simTick) ||
    simTick < 0 ||
    simTick > 0xffffffff ||
    typeof rs !== 'number' ||
    !Number.isInteger(rs) ||
    rs < I32_MIN ||
    rs > I32_MAX ||
    typeof ru !== 'number' ||
    !Number.isInteger(ru) ||
    ru < I32_MIN ||
    ru > I32_MAX ||
    typeof sRegionM !== 'number' ||
    !Number.isFinite(sRegionM) ||
    typeof uRegionM !== 'number' ||
    !isFiniteF32(uRegionM) ||
    typeof h !== 'number' ||
    !isFiniteF32(h) ||
    typeof yaw !== 'number' ||
    !Number.isFinite(yaw) ||
    typeof pitch !== 'number' ||
    !Number.isFinite(pitch) ||
    typeof vx !== 'number' ||
    !Number.isFinite(vx) ||
    typeof vy !== 'number' ||
    !Number.isFinite(vy) ||
    typeof vz !== 'number' ||
    !Number.isFinite(vz)
  ) {
    return null;
  }

  return {
    version: POSE_PACKET_VERSION,
    actorKind,
    mode,
    emote,
    entityId,
    simTick,
    rs,
    ru,
    sRegionM: unzero(sRegionM),
    uRegionM: unzero(uRegionM),
    h: unzero(h),
    yaw: unzero(yaw),
    pitch: unzero(pitch),
    vx: unzero(vx),
    vy: unzero(vy),
    vz: unzero(vz),
  };
}

/**
 * Converts a decoded Level-5 `(rs, ru)` region-local pose back to a wrap-safe `RingPos`
 * with zero float64 precision loss across great-ring circumferences.
 */
export function posePacketToRingPos(packet: Readonly<PosePacket>, circumferenceM: number): RingPos {
  if (!packet || typeof packet !== 'object' || Array.isArray(packet)) {
    return { ts0: 0, s: 0, u: 0, h: 0 };
  }
  const safeC = Number.isFinite(circumferenceM) && circumferenceM > 0 ? circumferenceM : 0;
  const tilesPerRegion = SHARED_WORLD_REGION_EDGE_M / TILE_BASE_M; // 32 exact
  const safeSRegion = Number.isFinite(packet.sRegionM) ? packet.sRegionM : 0;
  const safeURegion = Number.isFinite(packet.uRegionM) ? packet.uRegionM : 0;
  const safeRs = Number.isFinite(packet.rs) ? Math.trunc(packet.rs) : 0;
  const safeRu = Number.isFinite(packet.ru) ? Math.trunc(packet.ru) : 0;
  const safeH = Number.isFinite(packet.h) ? packet.h : 0;
  const localTileOffset = Math.floor(safeSRegion / TILE_BASE_M);
  const localS = safeSRegion - localTileOffset * TILE_BASE_M;
  const tilesAround = safeC > 0 ? Math.max(1, Math.round(safeC / TILE_BASE_M)) : 0;
  const rawTs0 = safeRs * tilesPerRegion + localTileOffset;
  const ts0 = tilesAround > 0 ? floorMod(rawTs0, tilesAround) : rawTs0;
  const u = safeRu * SHARED_WORLD_REGION_EDGE_M + safeURegion;
  return {
    ts0: Number.isFinite(ts0) ? unzero(ts0) : 0,
    s: Number.isFinite(localS) ? unzero(localS) : 0,
    u: Number.isFinite(u) ? unzero(u) : 0,
    h: unzero(safeH),
  };
}

/**
 * Converts a `RingPos` into exact Level-5 `(rs, ru)` and region-local `(sRegionM, uRegionM)`
 * offsets in `[0, 2048)` with zero `ts0 * TILE_BASE_M` overflow.
 */
export function ringPosToRegionLocal(
  pos: Readonly<RingPos>,
  circumferenceM: number,
): {
  readonly rs: number;
  readonly ru: number;
  readonly sRegionM: number;
  readonly uRegionM: number;
} {
  if (!pos || typeof pos !== 'object' || Array.isArray(pos)) {
    return { rs: 0, ru: 0, sRegionM: 0, uRegionM: 0 };
  }
  const safeC = Number.isFinite(circumferenceM) && circumferenceM > 0 ? circumferenceM : 0;
  const tilesPerRegion = SHARED_WORLD_REGION_EDGE_M / TILE_BASE_M; // 32 exact
  const ts0 = Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const s = Number.isFinite(pos.s) ? pos.s : 0;
  const u = Number.isFinite(pos.u) ? pos.u : 0;

  const regionsPerRing =
    safeC > 0 ? Math.max(1, Math.round(safeC / SHARED_WORLD_REGION_EDGE_M)) : 0;
  const tilesPerRing = regionsPerRing > 0 ? regionsPerRing * tilesPerRegion : 0;

  let remS = 0;
  let totalTiles = 0;
  if (tilesPerRing > 0) {
    const wrappedS = floorMod(s, safeC);
    const extraTiles = Math.floor(wrappedS / TILE_BASE_M);
    remS = wrappedS - extraTiles * TILE_BASE_M;
    totalTiles = floorMod(floorMod(ts0, tilesPerRing) + extraTiles, tilesPerRing);
  } else {
    const extraTiles = Math.floor(s / TILE_BASE_M);
    remS = s - extraTiles * TILE_BASE_M;
    totalTiles = ts0 + extraTiles;
  }
  const rawRs = Math.floor(totalTiles / tilesPerRegion);
  const rs = regionsPerRing > 0 ? floorMod(rawRs, regionsPerRing) : rawRs;
  const tileInRegion = floorMod(totalTiles, tilesPerRegion);
  const sRegionM = tileInRegion * TILE_BASE_M + remS;

  const ru = Math.floor(u / SHARED_WORLD_REGION_EDGE_M);
  const uRegionM = u - ru * SHARED_WORLD_REGION_EDGE_M;

  return {
    rs: Number.isFinite(rs) ? unzero(rs) : 0,
    ru: Number.isFinite(ru) ? unzero(ru) : 0,
    sRegionM: Number.isFinite(sRegionM) ? unzero(sRegionM) : 0,
    uRegionM: Number.isFinite(uRegionM) ? unzero(uRegionM) : 0,
  };
}

/**
 * Adaptive pose send rate in Hz (`docs/design/37-mcp-webmcp-and-shared-worlds.md`):
 * - `0 Hz` when idle (lets `RegionShardDO` hibernate cleanly)
 * - `15 Hz` when piloting craft (`flycycle` / `ship`)
 * - `10 Hz` when walking, gliding, or free-flying.
 */
export function poseSendRateHz(mode: PresenceMoveMode, moving: boolean): number {
  if (!moving) return 0;
  return mode === 'flycycle' || mode === 'ship' ? 15 : 10;
}

/** Returns send interval in milliseconds (`Infinity` when `0 Hz` idle hibernation). */
export function poseSendIntervalMs(mode: PresenceMoveMode, moving: boolean): number {
  const hz = poseSendRateHz(mode, moving);
  return hz > 0 ? 1000 / hz : Number.POSITIVE_INFINITY;
}

function normalizeWsOrigin(origin: string): string {
  if (typeof origin === 'string') {
    const trimmed = origin.trim().replace(/\/+$/, '');
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'http:') return `ws://${parsed.host}`;
      if (parsed.protocol === 'https:') return `wss://${parsed.host}`;
      if (parsed.protocol === 'ws:' || parsed.protocol === 'wss:') {
        return `${parsed.protocol}//${parsed.host}`;
      }
    } catch {
      // Fall through to default origin.
    }
  }
  return 'wss://arcward.app';
}

/** Builds a WebSocket URL (`ws://` or `wss://`) for a `RegionShardDO` endpoint. */
export function buildRegionShardWsUrl(
  origin: string,
  ringKey: string,
  coord: Readonly<SharedWorldRegionCoord>,
  opts: { readonly readOnly?: boolean; readonly hideAgents?: boolean } = {},
): string {
  const wsOrigin = normalizeWsOrigin(origin);
  const rk = encodeURIComponent(typeof ringKey === 'string' ? ringKey : '');
  const safeOpts = opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const rs =
    coord && typeof coord === 'object' && Number.isFinite(coord.rs) ? Math.trunc(coord.rs) : 0;
  const ru =
    coord && typeof coord === 'object' && Number.isFinite(coord.ru) ? Math.trunc(coord.ru) : 0;
  const params: string[] = [];
  if (safeOpts.readOnly) params.push('ro=1');
  if (safeOpts.hideAgents) params.push('hideAgents=1');
  const query = params.length > 0 ? `?${params.join('&')}` : '';
  return `${wsOrigin}/_/w/${rk}/shard/${rs}/${ru}/ws${query}`;
}

/** Builds a WebSocket URL (`ws://` or `wss://`) for the ring-wide `RingPresenceDO` endpoint. */
export function buildRingPresenceWsUrl(origin: string, ringKey: string): string {
  const wsOrigin = normalizeWsOrigin(origin);
  const rk = encodeURIComponent(typeof ringKey === 'string' ? ringKey : '');
  return `${wsOrigin}/_/w/${rk}/presence/ws`;
}

/** Minimal structural WebSocket interface compatible with browser `WebSocket` and deterministic mocks. */
export interface WebSocketLike {
  readonly readyState: number;
  binaryType: string;
  send(data: string | ArrayBufferLike | Uint8Array): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: string, listener: (ev: unknown) => void): void;
  removeEventListener(type: string, listener: (ev: unknown) => void): void;
}

export type WebSocketFactory = (url: string) => WebSocketLike;

export const WS_CONNECTING = WS_READY_CONNECTING;
export const WS_OPEN = WS_READY_OPEN;

export interface ManagedSocket {
  readonly url: string;
  readonly adapter: TransportAdapter;
  readonly isOpen: () => boolean;
  sendJson(payload: unknown): void;
  sendBinary(bytes: Uint8Array): void;
  close(): void;
}

export interface ManagedSocketHandlers {
  readonly onOpen?: (socket: ManagedSocket) => void;
  readonly onJson?: (msg: unknown) => void;
  readonly onBinary?: (bytes: Uint8Array) => void;
  readonly onClose?: (info?: { code: number; wasClean: boolean }) => void;
  readonly onReconnecting?: () => void;
  readonly onError?: (err?: Error) => void;
  readonly readOnly?: boolean;
  readonly autoReconnect?: boolean;
  readonly reconnectBackoff?: ReconnectBackoff | ReconnectBackoffConfig;
  readonly linkQuality?: LinkQualityTracker | LinkQualityOptions;
  readonly maxControlQueued?: number;
  readonly maxDatagramQueued?: number;
  readonly congestionBytes?: number;
}

/**
 * Opens a managed WebSocket backed by `@arcward/transport`'s canonical `WebSocketDoAdapter`:
 * routes JSON control messages through `adapter.control`, binary `44 B` poses through
 * `adapter.datagrams` (with bounded drop-oldest queueing and `bytes.slice()` alias protection),
 * enforces the `64 KiB` UTF-8 & binary cap, and detaches listeners cleanly on close.
 */
export function openManagedSocket(
  url: string,
  createSocket: WebSocketFactory,
  handlers: ManagedSocketHandlers = {},
): ManagedSocket {
  const safeHandlers: ManagedSocketHandlers =
    handlers && typeof handlers === 'object' && !Array.isArray(handlers) ? handlers : {};

  let clientClosed = false;
  let notifiedClose = false;
  let syncFactoryFailed = false;
  let syncFactoryError: unknown;
  let lastCloseCode = 1006;
  let lastCloseWasClean = false;
  let detachSocketClose = (): void => {};

  const adapterOpts: WebSocketDoAdapterOptions = {
    url,
    ...(safeHandlers.readOnly ? { endpoint: { origin: url, path: '/', readOnly: true } } : {}),
    maxMessageBytes: MAX_WS_PAYLOAD_BYTES,
    autoReconnect: safeHandlers.autoReconnect === true,
    ...(safeHandlers.reconnectBackoff !== undefined
      ? { reconnectBackoff: safeHandlers.reconnectBackoff }
      : {}),
    ...(safeHandlers.linkQuality !== undefined ? { linkQuality: safeHandlers.linkQuality } : {}),
    ...(safeHandlers.maxControlQueued !== undefined
      ? { maxControlQueued: safeHandlers.maxControlQueued }
      : {}),
    ...(safeHandlers.maxDatagramQueued !== undefined
      ? { maxDatagramQueued: safeHandlers.maxDatagramQueued }
      : {}),
    ...(safeHandlers.congestionBytes !== undefined
      ? { congestionBytes: safeHandlers.congestionBytes }
      : {}),
    socketFactory: (targetUrl) => {
      try {
        detachSocketClose();
        const sock = createSocket(targetUrl) as unknown as TransportWebSocketLike;
        const onRawClose = (ev: unknown): void => {
          const r =
            ev && typeof ev === 'object' ? (ev as { code?: unknown; wasClean?: unknown }) : null;
          lastCloseCode = typeof r?.code === 'number' && Number.isFinite(r.code) ? r.code : 1006;
          lastCloseWasClean = typeof r?.wasClean === 'boolean' ? r.wasClean : false;
        };
        sock.addEventListener?.('close', onRawClose);
        detachSocketClose = () => sock.removeEventListener?.('close', onRawClose);
        return sock;
      } catch (err) {
        syncFactoryFailed = true;
        syncFactoryError = err;
        throw err;
      }
    },
  };

  const adapter = createWebSocketDoAdapter(adapterOpts);
  let cleanupSubs = (): void => {};

  const managed: ManagedSocket = {
    url,
    adapter,
    isOpen: () => !clientClosed && adapter.state() === 'open',
    sendJson(payload: unknown): void {
      if (clientClosed) return;
      try {
        adapter.control.postMessage(payload);
      } catch {
        // Silently drop oversized (>64 KiB UTF-8), non-JSON, full-queue, or closed frames.
      }
    },
    sendBinary(bytes: Uint8Array): void {
      if (clientClosed) return;
      adapter.datagrams.send(bytes);
    },
    close(): void {
      if (clientClosed) return;
      clientClosed = true;
      cleanupSubs();
      adapter.close(1000, 'client-close');
    },
  };

  const unsubControl = adapter.onControl((msg) => {
    if (clientClosed) return;
    safeHandlers.onJson?.(msg);
  });
  const unsubDatagram = adapter.onDatagram((bytes) => {
    if (clientClosed) return;
    safeHandlers.onBinary?.(bytes);
  });
  const unsubError = adapter.onError((err) => {
    if (clientClosed) return;
    safeHandlers.onError?.(err);
  });
  const unsubState = adapter.onStateChange((state) => {
    if (clientClosed) return;
    if (state === 'open') {
      safeHandlers.onOpen?.(managed);
      return;
    }
    if (state === 'reconnecting') {
      safeHandlers.onReconnecting?.();
      return;
    }
    if (state === 'closed' && !notifiedClose) {
      notifiedClose = true;
      const closeInfo = { code: lastCloseCode, wasClean: lastCloseWasClean };
      cleanupSubs();
      safeHandlers.onClose?.(closeInfo);
    }
  });

  cleanupSubs = (): void => {
    detachSocketClose();
    unsubControl();
    unsubDatagram();
    unsubState();
    unsubError();
  };

  const connectPromise = adapter.connect();
  connectPromise.catch(() => {
    if (syncFactoryFailed || clientClosed || notifiedClose) return;
    if (adapter.state() !== 'reconnecting') {
      notifiedClose = true;
      const closeInfo = { code: lastCloseCode, wasClean: lastCloseWasClean };
      cleanupSubs();
      adapter.close(1006, 'connect-failed');
      safeHandlers.onClose?.(closeInfo);
    }
  });

  if (syncFactoryFailed) {
    cleanupSubs();
    adapter.close(1006, 'ctor-failed');
    throw syncFactoryError;
  }

  return managed;
}
