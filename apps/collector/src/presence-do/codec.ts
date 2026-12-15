// Exact 44-byte little-endian binary pose packet codec, MP3 interest-management tier selector,
// and velocity-envelope anti-cheat clamp (`docs/design/37-mcp-webmcp-and-shared-worlds.md`).
// Wire-identical to `apps/web/src/live-presence/wire.ts` (`POSE_PACKET_BYTES = 44`, little-endian).
import {
  POSE_EMOTES,
  type PoseEmote,
  type PoseMode,
  PRESENCE_REGION_EDGE_M,
  type PresenceActorKind,
} from './types.ts';

export const POSE_PACKET_BYTES = 44;
export const POSE_PACKET_VERSION = 1;

const MODE_TO_CODE: Readonly<Record<PoseMode, number>> = {
  walk: 0,
  glide: 1,
  fly: 2,
  flycycle: 3,
  ship: 4,
  swim: 5,
};

const CODE_TO_MODE: readonly PoseMode[] = ['walk', 'glide', 'fly', 'flycycle', 'ship', 'swim'];

const EMOTE_TO_CODE: Readonly<Record<PoseEmote, number>> = {
  none: 0,
  wave: 1,
  ping: 2,
  survey: 3,
  rally: 4,
};

const ANGLE_QUANT_SCALE = 10_000; // 0.0001 rad resolution in i16 (-3.2767..+3.2767 rad)
const VEL_SCALE = 100; // cm/s resolution in i16 (-327.67..+327.67 m/s)
const MAX_I16 = 32_767;

/** Maximum physically plausible horizontal+vertical speed per locomotion mode (m/s). */
export const MAX_SPEED_MPS_BY_MODE: Readonly<Record<PoseMode, number>> = {
  walk: 20,
  swim: 15,
  glide: 85,
  flycycle: 220,
  fly: 1_500,
  ship: 15_000,
};

/** Decoded 44-byte pose packet payload. */
export interface PosePacket {
  readonly version: number;
  readonly actorKind: PresenceActorKind;
  readonly mode: PoseMode;
  readonly emote: PoseEmote;
  readonly entityId: number;
  readonly simTick: number;
  /** Position along spinward axis within Level-5 region `[0, 2048)` m. */
  readonly sRegionM: number;
  /** Position along cross-ring axis within Level-5 region `[0, 2048)` m. */
  readonly uRegionM: number;
  /** Elevation above ring datum (m). */
  readonly h: number;
  /** Yaw in radians `[-pi, pi]`. */
  readonly yawRad: number;
  /** Pitch in radians `[-pi/2, pi/2]`. */
  readonly pitchRad: number;
  readonly vx: number;
  readonly vy: number;
  readonly vz: number;
  readonly rs: number;
  readonly ru: number;
}

function clampI16(v: number): number {
  if (Number.isNaN(v)) return 0;
  if (v >= MAX_I16) return MAX_I16;
  if (v <= -MAX_I16) return -MAX_I16;
  const r = Math.round(v);
  return r === 0 ? 0 : r;
}

function normZero(n: number): number {
  return Object.is(n, -0) ? 0 : n;
}

function isSafeF32(n: number): boolean {
  return Number.isFinite(n) && Math.abs(n) <= 3.4e38;
}

/** Encodes a validated `PosePacket` into an exact 44-byte little-endian `Uint8Array`. */
export function encodePosePacket(pkt: PosePacket, target?: Uint8Array, byteOffset = 0): Uint8Array {
  if (typeof pkt !== 'object' || pkt === null || Array.isArray(pkt)) {
    throw new RangeError('PosePacket must be an object');
  }
  if (
    pkt.version !== POSE_PACKET_VERSION ||
    !Number.isSafeInteger(pkt.entityId) ||
    pkt.entityId < 0 ||
    pkt.entityId > 0xffff ||
    !Number.isSafeInteger(pkt.simTick) ||
    pkt.simTick < 0 ||
    pkt.simTick > 0xffffffff ||
    !Number.isFinite(pkt.sRegionM) ||
    !isSafeF32(pkt.uRegionM) ||
    !isSafeF32(pkt.h) ||
    !Number.isFinite(pkt.yawRad) ||
    !Number.isFinite(pkt.pitchRad) ||
    !Number.isFinite(pkt.vx) ||
    !Number.isFinite(pkt.vy) ||
    !Number.isFinite(pkt.vz) ||
    !Number.isSafeInteger(pkt.rs) ||
    pkt.rs < -0x80000000 ||
    pkt.rs > 0x7fffffff ||
    !Number.isSafeInteger(pkt.ru) ||
    pkt.ru < -0x80000000 ||
    pkt.ru > 0x7fffffff
  ) {
    throw new RangeError('invalid PosePacket numeric field');
  }
  if (
    (pkt.actorKind !== 'human' && pkt.actorKind !== 'agent') ||
    !Object.hasOwn(MODE_TO_CODE, pkt.mode) ||
    !Object.hasOwn(EMOTE_TO_CODE, pkt.emote)
  ) {
    throw new RangeError('invalid PosePacket actorKind, mode, or emote');
  }
  const out = target ?? new Uint8Array(POSE_PACKET_BYTES);
  if (
    typeof byteOffset !== 'number' ||
    !Number.isInteger(byteOffset) ||
    byteOffset < 0 ||
    byteOffset + POSE_PACKET_BYTES > out.byteLength
  ) {
    throw new RangeError('target buffer too small for 44-byte pose packet');
  }
  const dv = new DataView(out.buffer, out.byteOffset + byteOffset, POSE_PACKET_BYTES);
  const actorBit = pkt.actorKind === 'agent' ? 1 : 0;
  const header = (pkt.version & 0x0f) | (actorBit << 4) | ((MODE_TO_CODE[pkt.mode] & 0x07) << 5);
  dv.setUint8(0, header);
  dv.setUint8(1, EMOTE_TO_CODE[pkt.emote]);
  dv.setUint16(2, pkt.entityId, true);
  dv.setUint32(4, pkt.simTick >>> 0, true);
  dv.setFloat64(8, normZero(pkt.sRegionM), true);
  dv.setFloat32(16, normZero(pkt.uRegionM), true);
  dv.setFloat32(20, normZero(pkt.h), true);
  dv.setInt16(24, clampI16(pkt.yawRad * ANGLE_QUANT_SCALE), true);
  dv.setInt16(26, clampI16(pkt.pitchRad * ANGLE_QUANT_SCALE), true);
  dv.setInt16(28, clampI16(pkt.vx * VEL_SCALE), true);
  dv.setInt16(30, clampI16(pkt.vy * VEL_SCALE), true);
  dv.setInt16(32, clampI16(pkt.vz * VEL_SCALE), true);
  dv.setUint16(34, 0, true);
  dv.setInt32(36, pkt.rs | 0, true);
  dv.setInt32(40, pkt.ru | 0, true);
  return out;
}

/** Decodes and strictly validates an exact 44-byte little-endian binary pose packet (`null` if invalid). */
export function decodePosePacket(raw: ArrayBuffer | ArrayBufferView | unknown): PosePacket | null {
  let bytes: Uint8Array;
  if (raw instanceof Uint8Array) {
    bytes = raw;
  } else if (ArrayBuffer.isView(raw)) {
    bytes = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  } else if (raw instanceof ArrayBuffer) {
    bytes = new Uint8Array(raw);
  } else {
    return null;
  }
  if (bytes.byteLength !== POSE_PACKET_BYTES) return null;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, POSE_PACKET_BYTES);
  const header = dv.getUint8(0);
  const version = header & 0x0f;
  if (version !== POSE_PACKET_VERSION) return null;
  const actorKind: PresenceActorKind = ((header >>> 4) & 0x01) === 1 ? 'agent' : 'human';
  const modeCode = (header >>> 5) & 0x07;
  const mode = CODE_TO_MODE[modeCode];
  if (!mode) return null;
  const emoteCode = dv.getUint8(1);
  const emote = POSE_EMOTES[emoteCode];
  if (!emote) return null;

  const entityId = dv.getUint16(2, true);
  const simTick = dv.getUint32(4, true);
  const sRegionM = dv.getFloat64(8, true);
  const uRegionM = dv.getFloat32(16, true);
  const h = dv.getFloat32(20, true);
  if (!Number.isFinite(sRegionM) || !Number.isFinite(uRegionM) || !Number.isFinite(h)) {
    return null;
  }
  // Reject wildly out-of-region coordinates (allowing slight border hysteresis).
  if (
    sRegionM < -64 ||
    sRegionM > PRESENCE_REGION_EDGE_M + 64 ||
    uRegionM < -64 ||
    uRegionM > PRESENCE_REGION_EDGE_M + 64 ||
    h < -20_000 ||
    h > 500_000
  ) {
    return null;
  }

  const yawRad = normZero(dv.getInt16(24, true) / ANGLE_QUANT_SCALE);
  const pitchRad = normZero(dv.getInt16(26, true) / ANGLE_QUANT_SCALE);
  const vx = normZero(dv.getInt16(28, true) / VEL_SCALE);
  const vy = normZero(dv.getInt16(30, true) / VEL_SCALE);
  const vz = normZero(dv.getInt16(32, true) / VEL_SCALE);
  const rs = dv.getInt32(36, true);
  const ru = dv.getInt32(40, true);

  return {
    version,
    actorKind,
    mode,
    emote,
    entityId,
    simTick,
    sRegionM: normZero(sRegionM),
    uRegionM: normZero(uRegionM),
    h: normZero(h),
    yawRad,
    pitchRad,
    vx,
    vy,
    vz,
    rs,
    ru,
  };
}

export interface VelocityClampResult {
  readonly packet: PosePacket;
  readonly clamped: boolean;
}

/**
 * Clamps a candidate pose displacement against the actor's locomotion velocity envelope so
 * malformed/speed-hack clients cannot teleport wildly across a shard between pose updates.
 */
export function clampPoseVelocityEnvelope(
  prev: PosePacket | null | undefined,
  next: PosePacket,
  dtS: number,
): VelocityClampResult {
  if (!prev || prev.rs !== next.rs || prev.ru !== next.ru) {
    return { packet: next, clamped: false };
  }
  const safeDt = Number.isFinite(dtS) ? Math.max(0.05, Math.min(5, dtS)) : 0.1;
  const maxSpeed = Object.hasOwn(MAX_SPEED_MPS_BY_MODE, next.mode)
    ? MAX_SPEED_MPS_BY_MODE[next.mode]
    : MAX_SPEED_MPS_BY_MODE.walk;
  // Generous 1.5x margin + 12 m jitter allowance so legitimate lag spikes never snap.
  const maxStepM = maxSpeed * safeDt * 1.5 + 12;
  const ds = next.sRegionM - prev.sRegionM;
  const du = next.uRegionM - prev.uRegionM;
  const dh = next.h - prev.h;
  const distM = Math.hypot(ds, du, dh);
  if (!Number.isFinite(distM) || distM <= maxStepM) {
    return { packet: next, clamped: false };
  }
  const ratio = distM > 0 ? maxStepM / distM : 0;
  const clampedSpeed = Math.hypot(next.vx, next.vy, next.vz);
  const velRatio =
    Number.isFinite(clampedSpeed) && clampedSpeed > maxSpeed ? maxSpeed / clampedSpeed : 1;
  return {
    clamped: true,
    packet: {
      ...next,
      sRegionM: normZero(prev.sRegionM + ds * ratio),
      uRegionM: normZero(prev.uRegionM + du * ratio),
      h: normZero(prev.h + dh * ratio),
      vx: normZero(next.vx * velRatio),
      vy: normZero(next.vy * velRatio),
      vz: normZero(next.vz * velRatio),
    },
  };
}

/** MP3 interest-management cadence tiers: nearest 16 @ 10 Hz, 17–32 @ 2 Hz, >32 @ 0.5 Hz. */
export type InterestTierHz = 10 | 2 | 0.5;

export const MP3_TIER1_MAX_RANK = 16;
export const MP3_TIER2_MAX_RANK = 32;
export const MP3_TIER1_INTERVAL_MS = 100;
export const MP3_TIER2_INTERVAL_MS = 500;
export const MP3_TIER3_INTERVAL_MS = 2_000;

export interface InterestPeerCandidate {
  readonly entityId: number;
  readonly actorKind: PresenceActorKind;
  readonly distM: number;
}

export interface InterestSelection {
  readonly entityId: number;
  readonly tierHz: InterestTierHz;
  readonly minIntervalMs: number;
}

/**
 * Assigns MP3 interest tiers relative to a viewer:
 *   - Ranks `0..15` (nearest 16): `10 Hz` (`100 ms`)
 *   - Ranks `16..31` (17..32): `2 Hz` (`500 ms`)
 *   - Ranks `>= 32` (>32): `0.5 Hz` (`2,000 ms`)
 * Excludes `'agent'` actors when `hideAgents === true`.
 */
export function selectInterestTiers(
  peers: readonly InterestPeerCandidate[],
  hideAgents: boolean,
): Map<number, InterestSelection> {
  if (!Array.isArray(peers)) return new Map();
  const filtered = hideAgents ? peers.filter((p) => p && p.actorKind !== 'agent') : [...peers];
  const safeDist = (d: number): number => (Number.isFinite(d) ? d : Number.POSITIVE_INFINITY);
  filtered.sort((a, b) => safeDist(a.distM) - safeDist(b.distM) || a.entityId - b.entityId);
  const out = new Map<number, InterestSelection>();
  for (let i = 0; i < filtered.length; i++) {
    const peer = filtered[i];
    if (!peer) continue;
    const tierHz: InterestTierHz = i < MP3_TIER1_MAX_RANK ? 10 : i < MP3_TIER2_MAX_RANK ? 2 : 0.5;
    const minIntervalMs =
      tierHz === 10
        ? MP3_TIER1_INTERVAL_MS
        : tierHz === 2
          ? MP3_TIER2_INTERVAL_MS
          : MP3_TIER3_INTERVAL_MS;
    out.set(peer.entityId, { entityId: peer.entityId, tierHz, minIntervalMs });
  }
  return out;
}
