// Compact 44-byte fixed binary pose packet codec and MP3 interest-management tier selector
// for Phase-2 live presence shards (`docs/design/37-mcp-webmcp-and-shared-worlds.md`).
// Pure CPU, zero allocations on target-buffer encode, zero DOM/WebGPU dependencies.

/** Fixed wire size of one binary pose packet, in bytes. */
export const POSE_PACKET_BYTES = 44;

/** Current binary pose wire format version (4-bit field, 1..15). */
export const POSE_PACKET_VERSION = 1;

/** Velocity quantization step (m/s per i16 LSB -> +/- 1,638.35 m/s range). */
export const POSE_VEL_STEP_MPS = 0.05;
/** Maximum representable velocity component magnitude (m/s). */
export const POSE_MAX_VEL_MPS = 32_767 * POSE_VEL_STEP_MPS;

/** MP3 interest-management limits and send rates (`docs/design/37`). */
export const INTEREST_NEAR_LIMIT = 16;
export const INTEREST_MID_LIMIT = 32;
export const INTEREST_NEAR_HZ = 10;
export const INTEREST_MID_HZ = 2;
export const INTEREST_FAR_HZ = 0.5;

export const POSE_SEND_HZ_WALK = 10;
export const POSE_SEND_HZ_CRAFT = 15;
export const POSE_SEND_HZ_IDLE = 0;

export type PoseActorKind = 'human' | 'agent';

export type PoseLocomotionMode = 'walk' | 'glide' | 'flycycle' | 'ship' | 'fly' | 'swim';

export type PoseEmote = 'none' | 'wave' | 'rally' | 'survey';

const MODE_TO_ID: Readonly<Record<PoseLocomotionMode, number>> = {
  walk: 0,
  glide: 1,
  flycycle: 2,
  ship: 3,
  fly: 4,
  swim: 5,
};

const ID_TO_MODE: readonly (PoseLocomotionMode | undefined)[] = [
  'walk',
  'glide',
  'flycycle',
  'ship',
  'fly',
  'swim',
];

const EMOTE_TO_ID: Readonly<Record<PoseEmote, number>> = {
  none: 0,
  wave: 1,
  rally: 2,
  survey: 3,
};

const ID_TO_EMOTE: readonly (PoseEmote | undefined)[] = ['none', 'wave', 'rally', 'survey'];

const I16_MAX = 32_767;
const I16_MIN = -32_767;
const U16_MAX = 65_535;
const U32_MAX = 0xffff_ffff;
const I32_MIN = -2_147_483_648;
const I32_MAX = 2_147_483_647;
const PI = Math.PI;
const HALF_PI = Math.PI / 2;
const TWO_PI = Math.PI * 2;

export interface PosePacket {
  readonly version?: number;
  readonly actorKind: PoseActorKind;
  readonly mode: PoseLocomotionMode;
  readonly emote: PoseEmote;
  /** Compact shard-local actor identifier (`0..65535`). */
  readonly entityId: number;
  /** Monotonic sim tick (`0..4294967295`). */
  readonly simTick: number;
  /** Region-local spinward offset in metres (`f64`). */
  readonly sRegionM: number;
  /** Region-local cross-ring offset in metres (`f32`). */
  readonly uRegionM: number;
  /** Elevation above ring datum in metres (`f32`). */
  readonly h: number;
  /** Facing yaw in radians (wrapped to `[-pi, pi]`, quantized to `i16`). */
  readonly yawRad: number;
  /** Facing pitch in radians (clamped to `[-pi/2, pi/2]`, quantized to `i16`). */
  readonly pitchRad: number;
  /** Spinward velocity m/s (`0.05 m/s` LSB, quantized to `i16`). */
  readonly vxMps: number;
  /** Cross-ring velocity m/s (`0.05 m/s` LSB, quantized to `i16`). */
  readonly vyMps: number;
  /** Vertical velocity m/s (`0.05 m/s` LSB, quantized to `i16`). */
  readonly vzMps: number;
  /** Level-5 (`2,048 m`) spinward region coordinate (`i32`, default `0`). */
  readonly rs?: number;
  /** Level-5 (`2,048 m`) cross-ring region coordinate (`i32`, default `0`). */
  readonly ru?: number;
}

export interface DecodedPosePacket extends Required<PosePacket> {}

function assertFinite(name: string, v: unknown): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) {
    throw new RangeError(`pose-wire: ${name} must be a finite number, got ${String(v)}`);
  }
  return v;
}

function assertSafeIntRange(name: string, v: unknown, min: number, max: number): number {
  const n = assertFinite(name, v);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new RangeError(`pose-wire: ${name} must be an integer in [${min}, ${max}], got ${n}`);
  }
  return n;
}

function wrapSignedPi(rad: number): number {
  let a = ((((rad + PI) % TWO_PI) + TWO_PI) % TWO_PI) - PI;
  if (a === -PI && rad > 0) a = PI;
  return a + 0;
}

function quantizeAngle(rad: number, maxRad: number): number {
  const clamped = Math.max(-maxRad, Math.min(maxRad, rad));
  const q = Math.round((clamped / maxRad) * I16_MAX);
  return Math.max(I16_MIN, Math.min(I16_MAX, q)) + 0;
}

function dequantizeAngle(q: number, maxRad: number): number {
  const clamped = Math.max(I16_MIN, Math.min(I16_MAX, q));
  return (clamped / I16_MAX) * maxRad + 0;
}

function quantizeVel(mps: number): number {
  const q = Math.round(mps / POSE_VEL_STEP_MPS);
  return Math.max(I16_MIN, Math.min(I16_MAX, q)) + 0;
}

function dequantizeVel(q: number): number {
  const clamped = Math.max(I16_MIN, Math.min(I16_MAX, q));
  return Math.round(clamped * POSE_VEL_STEP_MPS * 100) / 100 + 0;
}

/**
 * Encodes one pose into a 44-byte little-endian binary packet:
 * - `0..1`   `u8`  `version (bits 0..3) | actorKind (bit 4) | mode (bits 5..7)`
 * - `1..2`   `u8`  `emote (bits 0..3) | reserved (bits 4..7 = 0)`
 * - `2..4`   `u16` `entityId`
 * - `4..8`   `u32` `simTick`
 * - `8..16`  `f64` `sRegionM`
 * - `16..20` `f32` `uRegionM`
 * - `20..24` `f32` `h`
 * - `24..26` `i16` `yawQ`
 * - `26..28` `i16` `pitchQ`
 * - `28..30` `i16` `vxQ`
 * - `30..32` `i16` `vyQ`
 * - `32..34` `i16` `vzQ`
 * - `34..36` `u16` `reserved (0)`
 * - `36..40` `i32` `rs`
 * - `40..44` `i32` `ru`
 */
let cachedEncodeBuf: ArrayBufferLike | null = null;
let cachedEncodeOffset = -1;
let cachedEncodeView: DataView | null = null;

function getEncodeView(buf: Uint8Array): DataView {
  if (
    cachedEncodeView !== null &&
    cachedEncodeBuf === buf.buffer &&
    cachedEncodeOffset === buf.byteOffset
  ) {
    return cachedEncodeView;
  }
  const view = new DataView(buf.buffer, buf.byteOffset, POSE_PACKET_BYTES);
  cachedEncodeBuf = buf.buffer;
  cachedEncodeOffset = buf.byteOffset;
  cachedEncodeView = view;
  return view;
}

export function encodePosePacket(pose: PosePacket, out?: Uint8Array): Uint8Array {
  if (!pose || typeof pose !== 'object' || Array.isArray(pose)) {
    throw new RangeError('pose-wire: pose must be an object');
  }
  const version = pose.version ?? POSE_PACKET_VERSION;
  if (version !== POSE_PACKET_VERSION) {
    throw new RangeError(`pose-wire: unsupported version ${String(version)}`);
  }
  if (pose.actorKind !== 'human' && pose.actorKind !== 'agent') {
    throw new RangeError(`pose-wire: invalid actorKind "${String(pose.actorKind)}"`);
  }
  const modeId = Object.hasOwn(MODE_TO_ID, pose.mode) ? MODE_TO_ID[pose.mode] : undefined;
  if (modeId === undefined) {
    throw new RangeError(`pose-wire: invalid mode "${String(pose.mode)}"`);
  }
  const emoteId = Object.hasOwn(EMOTE_TO_ID, pose.emote) ? EMOTE_TO_ID[pose.emote] : undefined;
  if (emoteId === undefined) {
    throw new RangeError(`pose-wire: invalid emote "${String(pose.emote)}"`);
  }

  const entityId = assertSafeIntRange('entityId', pose.entityId, 0, U16_MAX);
  const simTick = assertSafeIntRange('simTick', pose.simTick, 0, U32_MAX);
  const sRegionM = assertFinite('sRegionM', pose.sRegionM);
  const uRegionM = assertFinite('uRegionM', pose.uRegionM);
  const h = assertFinite('h', pose.h);
  const yawRad = assertFinite('yawRad', pose.yawRad);
  const pitchRad = assertFinite('pitchRad', pose.pitchRad);
  const vxMps = assertFinite('vxMps', pose.vxMps);
  const vyMps = assertFinite('vyMps', pose.vyMps);
  const vzMps = assertFinite('vzMps', pose.vzMps);
  const rs = pose.rs === undefined ? 0 : assertSafeIntRange('rs', pose.rs, I32_MIN, I32_MAX);
  const ru = pose.ru === undefined ? 0 : assertSafeIntRange('ru', pose.ru, I32_MIN, I32_MAX);

  if (
    Math.fround(uRegionM) === Number.POSITIVE_INFINITY ||
    Math.fround(uRegionM) === Number.NEGATIVE_INFINITY
  ) {
    throw new RangeError(`pose-wire: uRegionM overflows f32 (${uRegionM})`);
  }
  if (Math.fround(h) === Number.POSITIVE_INFINITY || Math.fround(h) === Number.NEGATIVE_INFINITY) {
    throw new RangeError(`pose-wire: h overflows f32 (${h})`);
  }

  let buf: Uint8Array;
  if (out !== undefined) {
    if (!(out instanceof Uint8Array) || out.byteLength < POSE_PACKET_BYTES) {
      throw new RangeError(
        `pose-wire: output buffer must be a Uint8Array of at least ${POSE_PACKET_BYTES} bytes`,
      );
    }
    buf = out.byteLength === POSE_PACKET_BYTES ? out : out.subarray(0, POSE_PACKET_BYTES);
  } else {
    buf = new Uint8Array(POSE_PACKET_BYTES);
  }

  const view = getEncodeView(buf);
  const actorBit = pose.actorKind === 'agent' ? 1 : 0;
  const verFlags = (version & 0x0f) | (actorBit << 4) | ((modeId & 0x07) << 5);

  view.setUint8(0, verFlags);
  view.setUint8(1, emoteId & 0x0f);
  view.setUint16(2, entityId, true);
  view.setUint32(4, simTick, true);
  view.setFloat64(8, sRegionM + 0, true);
  view.setFloat32(16, uRegionM + 0, true);
  view.setFloat32(20, h + 0, true);
  view.setInt16(24, quantizeAngle(wrapSignedPi(yawRad), PI), true);
  view.setInt16(26, quantizeAngle(pitchRad, HALF_PI), true);
  view.setInt16(28, quantizeVel(vxMps), true);
  view.setInt16(30, quantizeVel(vyMps), true);
  view.setInt16(32, quantizeVel(vzMps), true);
  view.setUint16(34, 0, true);
  view.setInt32(36, rs, true);
  view.setInt32(40, ru, true);

  return buf;
}

/** Decodes and validates a 44-byte binary pose packet. Throws `RangeError` on any corruption. */
export function decodePosePacket(raw: ArrayBuffer | ArrayBufferView): DecodedPosePacket {
  let view: DataView;
  if (raw instanceof DataView) {
    if (raw.byteLength !== POSE_PACKET_BYTES) {
      throw new RangeError(
        `pose-wire: expected exactly ${POSE_PACKET_BYTES} bytes, got ${raw.byteLength}`,
      );
    }
    view = raw;
  } else if (ArrayBuffer.isView(raw)) {
    if (raw.byteLength !== POSE_PACKET_BYTES) {
      throw new RangeError(
        `pose-wire: expected exactly ${POSE_PACKET_BYTES} bytes, got ${raw.byteLength}`,
      );
    }
    view = new DataView(raw.buffer, raw.byteOffset, POSE_PACKET_BYTES);
  } else if (raw instanceof ArrayBuffer) {
    if (raw.byteLength !== POSE_PACKET_BYTES) {
      throw new RangeError(
        `pose-wire: expected exactly ${POSE_PACKET_BYTES} bytes, got ${raw.byteLength}`,
      );
    }
    view = new DataView(raw, 0, POSE_PACKET_BYTES);
  } else {
    throw new RangeError('pose-wire: input must be an ArrayBuffer or ArrayBufferView');
  }
  const verFlags = view.getUint8(0);
  const version = verFlags & 0x0f;
  if (version !== POSE_PACKET_VERSION) {
    throw new RangeError(`pose-wire: unsupported packet version ${version}`);
  }
  const actorKind: PoseActorKind = (verFlags & 0x10) !== 0 ? 'agent' : 'human';
  const modeId = (verFlags >> 5) & 0x07;
  const mode = ID_TO_MODE[modeId];
  if (mode === undefined) {
    throw new RangeError(`pose-wire: unknown mode id ${modeId}`);
  }
  const emoteByte = view.getUint8(1);
  const emoteId = emoteByte & 0x0f;
  const emote = ID_TO_EMOTE[emoteId];
  if (emote === undefined) {
    throw new RangeError(`pose-wire: unknown emote id ${emoteId}`);
  }

  const entityId = view.getUint16(2, true);
  const simTick = view.getUint32(4, true);
  const sRegionM = view.getFloat64(8, true) + 0;
  const uRegionM = view.getFloat32(16, true) + 0;
  const h = view.getFloat32(20, true) + 0;
  if (!Number.isFinite(sRegionM) || !Number.isFinite(uRegionM) || !Number.isFinite(h)) {
    throw new RangeError('pose-wire: decoded non-finite coordinate');
  }

  const yawRad = dequantizeAngle(view.getInt16(24, true), PI);
  const pitchRad = dequantizeAngle(view.getInt16(26, true), HALF_PI);
  const vxMps = dequantizeVel(view.getInt16(28, true));
  const vyMps = dequantizeVel(view.getInt16(30, true));
  const vzMps = dequantizeVel(view.getInt16(32, true));
  const rs = view.getInt32(36, true);
  const ru = view.getInt32(40, true);

  return {
    version,
    actorKind,
    mode,
    emote,
    entityId,
    simTick,
    sRegionM,
    uRegionM,
    h,
    yawRad,
    pitchRad,
    vxMps,
    vyMps,
    vzMps,
    rs,
    ru,
  };
}

/** JSON mirror for Remote MCP / admin debugging (`docs/design/37`). */
export function posePacketToJson(pose: PosePacket): DecodedPosePacket {
  return decodePosePacket(encodePosePacket(pose));
}

/** Parses and validates a JSON pose mirror back through the exact binary constraints. */
export function posePacketFromJson(raw: unknown): DecodedPosePacket {
  return decodePosePacket(encodePosePacket(raw as PosePacket));
}

export type PresenceInterestTier = 'near' | 'mid' | 'far';

export interface PresenceInterestCandidate {
  readonly entityId: number;
  readonly distM: number;
  readonly actorKind?: PoseActorKind;
}

export interface PresenceInterestAssignment {
  readonly entityId: number;
  readonly actorKind: PoseActorKind;
  readonly distM: number;
  readonly rank: number;
  readonly tier: PresenceInterestTier;
  readonly hz: number;
  readonly intervalMs: number;
}

export interface PresenceInterestOptions {
  /** Human sovereignty toggle: excludes `actorKind === 'agent'` when true. */
  readonly hideAgents?: boolean;
  /** Override near tier count (default 16). */
  readonly nearLimit?: number;
  /** Override mid tier upper count (default 32). */
  readonly midLimit?: number;
}

/**
 * Assigns MP3 interest-management update tiers on a single canonical ring (never split instances):
 * - Nearest `16` actors: `'near'` (`10 Hz`, `100 ms`)
 * - Actors `17..32`: `'mid'` (`2 Hz`, `500 ms`)
 * - Beyond `32`: `'far'` (`0.5 Hz`, `2,000 ms` distant silhouettes)
 */
export function selectPresenceInterest(
  candidates: readonly PresenceInterestCandidate[],
  opts: PresenceInterestOptions = {},
): PresenceInterestAssignment[] {
  if (!Array.isArray(candidates) || candidates.length === 0) return [];
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const hideAgents = safeOpts.hideAgents === true;
  const nearLimit =
    safeOpts.nearLimit !== undefined &&
    Number.isFinite(safeOpts.nearLimit) &&
    safeOpts.nearLimit >= 0
      ? Math.floor(safeOpts.nearLimit)
      : INTEREST_NEAR_LIMIT;
  const midLimit =
    safeOpts.midLimit !== undefined &&
    Number.isFinite(safeOpts.midLimit) &&
    safeOpts.midLimit >= nearLimit
      ? Math.floor(safeOpts.midLimit)
      : Math.max(nearLimit, INTEREST_MID_LIMIT);

  const bestByEntity = new Map<
    number,
    { entityId: number; actorKind: PoseActorKind; distM: number }
  >();
  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i];
    if (!c || typeof c !== 'object') continue;
    if (
      typeof c.entityId !== 'number' ||
      !Number.isInteger(c.entityId) ||
      c.entityId < 0 ||
      c.entityId > U16_MAX
    ) {
      continue;
    }
    if (typeof c.distM !== 'number' || !Number.isFinite(c.distM) || c.distM < 0) continue;
    const actorKind: PoseActorKind = c.actorKind === 'agent' ? 'agent' : 'human';
    if (hideAgents && actorKind === 'agent') continue;
    const existing = bestByEntity.get(c.entityId);
    if (existing === undefined || c.distM < existing.distM) {
      bestByEntity.set(c.entityId, { entityId: c.entityId, actorKind, distM: c.distM + 0 });
    }
  }
  const filtered = Array.from(bestByEntity.values());

  filtered.sort((a, b) => (a.distM !== b.distM ? a.distM - b.distM : a.entityId - b.entityId));

  const out: PresenceInterestAssignment[] = [];
  for (let rank = 0; rank < filtered.length; rank++) {
    const item = filtered[rank] as { entityId: number; actorKind: PoseActorKind; distM: number };
    let tier: PresenceInterestTier;
    let hz: number;
    if (rank < nearLimit) {
      tier = 'near';
      hz = INTEREST_NEAR_HZ;
    } else if (rank < midLimit) {
      tier = 'mid';
      hz = INTEREST_MID_HZ;
    } else {
      tier = 'far';
      hz = INTEREST_FAR_HZ;
    }
    out.push({
      entityId: item.entityId,
      actorKind: item.actorKind,
      distM: item.distM,
      rank,
      tier,
      hz,
      intervalMs: Math.round(1_000 / hz),
    });
  }
  return out;
}

/**
 * Returns recommended pose send rate (`Hz`) for the local client (`docs/design/37`):
 * - `0 Hz` when idle (lets `RegionShardDO` hibernate at zero cost)
 * - `15 Hz` in high-speed craft (`flycycle` / `ship`)
 * - `10 Hz` in `walk` / `glide` / `fly` / `swim`
 */
export function poseSendRateHz(mode: PoseLocomotionMode, isIdle: boolean): number {
  if (isIdle) return POSE_SEND_HZ_IDLE;
  return mode === 'flycycle' || mode === 'ship' ? POSE_SEND_HZ_CRAFT : POSE_SEND_HZ_WALK;
}

/** Returns recommended pose send interval in ms, or `null` when idle (hibernating). */
export function poseSendIntervalMs(mode: PoseLocomotionMode, isIdle: boolean): number | null {
  const hz = poseSendRateHz(mode, isIdle);
  return hz > 0 ? Math.round(1_000 / hz) : null;
}
