// Validated wire codec & binary area-edit pack/unpack for SidekickDO handoff/take-back
// (`RingSpec.seed` stays a strict uint64 bigint; chunk buffers stay packed binary; no raw casts).
import {
  type Condition,
  DEFAULT_RING_BANDS,
  DEFAULT_RING_ENDS,
  DEFAULT_WORLD_GENERATOR,
  type LightScheme,
  type RingPos,
  type RingSpec,
  type SidekickBehaviour,
  type SidekickRef,
  type SidekickSnapshot,
  type SidekickState,
  type SidekickTask,
} from '@arcward/core';
import { DIG_SNAPSHOT_VERSION, type DigSnapshot, MAX_DIG_SNAPSHOT_CHUNKS } from '@arcward/sim';
import {
  resolveSidekickIdentity,
  SIDEKICK_DO_MAX_QUEUE_LEN,
  type SidekickResolvedRefsMap,
} from './types.ts';

const AREA_EDITS_MAGIC = 0x44454b41; // 'AKED' little-endian
const AREA_EDITS_VERSION = 1;
const AREA_EDITS_HEADER_BYTES = 12;
const MAX_SEED_U64 = (1n << 64n) - 1n;
const MAX_REF_MAP_ENTRIES = 64;
const FORBIDDEN_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
  'placeMemory',
  'place_memory',
  'prompts',
  'memory',
  'modelOutput',
]);

function own(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function asRecord(raw: unknown, label: string): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new RangeError(`${label} must be an object`);
  }
  const rec = raw as Record<string, unknown>;
  for (const key of Object.keys(rec)) {
    if (FORBIDDEN_KEYS.has(key)) {
      throw new RangeError(`${label} contains forbidden key: ${key}`);
    }
  }
  return rec;
}

function finiteNum(raw: unknown, label: string, min = -Infinity, max = Infinity): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < min || raw > max) {
    throw new RangeError(`${label} must be a finite number in [${min}, ${max}]`);
  }
  return raw;
}

function boundedStr(raw: unknown, label: string, maxLen = 128): string {
  if (typeof raw !== 'string') throw new RangeError(`${label} must be a string`);
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > maxLen) {
    throw new RangeError(`${label} must be 1..${maxLen} chars`);
  }
  for (let i = 0; i < trimmed.length; i++) {
    const c = trimmed.charCodeAt(i);
    if (c < 0x20 || c === 0x7f) throw new RangeError(`${label} contains control characters`);
  }
  return trimmed;
}

export function bytesToBase64(bytes: ArrayBuffer | Uint8Array): string {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (u8.byteLength === 0) return '';
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < u8.length; i += chunk) {
    bin += String.fromCharCode(...u8.subarray(i, Math.min(i + chunk, u8.length)));
  }
  return btoa(bin);
}

export function base64ToArrayBuffer(raw: unknown, label = 'areaEditsBase64'): ArrayBuffer {
  if (typeof raw !== 'string') throw new RangeError(`${label} must be a base64 string`);
  if (raw.length === 0) return new ArrayBuffer(0);
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(raw) || raw.length % 4 !== 0) {
    throw new RangeError(`${label} is invalid base64`);
  }
  let bin: string;
  try {
    bin = atob(raw);
  } catch {
    throw new RangeError(`${label} could not be decoded`);
  }
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}

/** Packs `DigSnapshot` chunks deterministically into a single validated binary `ArrayBuffer`. */
export function packAreaEditsBinary(chunks: readonly ArrayBuffer[]): ArrayBuffer {
  if (chunks.length > MAX_DIG_SNAPSHOT_CHUNKS) {
    throw new RangeError(`chunk count exceeds limit ${MAX_DIG_SNAPSHOT_CHUNKS}`);
  }
  let totalBytes = AREA_EDITS_HEADER_BYTES;
  for (let i = 0; i < chunks.length; i++) {
    const buf = chunks[i];
    if (!(buf instanceof ArrayBuffer)) {
      throw new RangeError(`areaEdits chunk[${i}] must be an ArrayBuffer`);
    }
    totalBytes += 4 + buf.byteLength;
  }
  const out = new ArrayBuffer(totalBytes);
  const view = new DataView(out);
  const bytes = new Uint8Array(out);
  view.setUint32(0, AREA_EDITS_MAGIC, true);
  view.setUint32(4, AREA_EDITS_VERSION, true);
  view.setUint32(8, chunks.length, true);
  let offset = AREA_EDITS_HEADER_BYTES;
  for (let i = 0; i < chunks.length; i++) {
    const c = chunks[i] as ArrayBuffer;
    view.setUint32(offset, c.byteLength, true);
    offset += 4;
    bytes.set(new Uint8Array(c), offset);
    offset += c.byteLength;
  }
  return out;
}

/** Unpacks a binary `areaEdits` buffer cleanly into a validated `DigSnapshot`. */
export function unpackAreaEditsBinary(buf: ArrayBuffer): DigSnapshot {
  if (!(buf instanceof ArrayBuffer)) {
    throw new RangeError('areaEdits must be an ArrayBuffer');
  }
  if (buf.byteLength === 0) {
    return { version: DIG_SNAPSHOT_VERSION, chunks: [] };
  }
  if (buf.byteLength < AREA_EDITS_HEADER_BYTES) {
    throw new RangeError('areaEdits buffer truncated before header');
  }
  const view = new DataView(buf);
  const magic = view.getUint32(0, true);
  const ver = view.getUint32(4, true);
  const count = view.getUint32(8, true);
  if (magic !== AREA_EDITS_MAGIC || ver !== AREA_EDITS_VERSION) {
    throw new RangeError('areaEdits header magic or version mismatch');
  }
  if (count > MAX_DIG_SNAPSHOT_CHUNKS) {
    throw new RangeError(`areaEdits chunk count ${count} exceeds ${MAX_DIG_SNAPSHOT_CHUNKS}`);
  }
  let offset = AREA_EDITS_HEADER_BYTES;
  const chunks: ArrayBuffer[] = [];
  for (let i = 0; i < count; i++) {
    if (offset + 4 > buf.byteLength) {
      throw new RangeError('areaEdits chunk header truncated');
    }
    const len = view.getUint32(offset, true);
    offset += 4;
    if (offset + len > buf.byteLength) {
      throw new RangeError('areaEdits chunk payload truncated');
    }
    chunks.push(buf.slice(offset, offset + len));
    offset += len;
  }
  if (offset !== buf.byteLength) {
    throw new RangeError('areaEdits contains trailing bytes');
  }
  return { version: DIG_SNAPSHOT_VERSION, chunks };
}

function parseRingPos(raw: unknown, label: string): RingPos {
  const r = asRecord(raw, label);
  return {
    ts0: finiteNum(own(r, 'ts0'), `${label}.ts0`),
    s: finiteNum(own(r, 's'), `${label}.s`),
    u: finiteNum(own(r, 'u'), `${label}.u`),
    h: finiteNum(own(r, 'h'), `${label}.h`),
  };
}

function parseRgb(raw: unknown, label: string): readonly [number, number, number] {
  if (!Array.isArray(raw) || raw.length !== 3) throw new RangeError(`${label} must be 3 numbers`);
  return [
    finiteNum(raw[0], `${label}[0]`, 0, 100),
    finiteNum(raw[1], `${label}[1]`, 0, 100),
    finiteNum(raw[2], `${label}[2]`, 0, 100),
  ];
}

function parseSeedBigInt(raw: unknown): bigint {
  let seed: bigint;
  if (typeof raw === 'bigint') {
    seed = raw;
  } else if (typeof raw === 'string' && /^(?:0x[0-9a-fA-F]{1,16}|\d{1,20})$/.test(raw.trim())) {
    seed = BigInt(raw.trim());
  } else {
    throw new RangeError('spec.seed must be a canonical uint64 string or bigint');
  }
  if (seed < 0n || seed > MAX_SEED_U64) {
    throw new RangeError('spec.seed out of [0, 2^64-1] range');
  }
  return seed;
}

function parseLightScheme(raw: unknown): LightScheme {
  const rec = asRecord(raw, 'spec.light');
  const kind = own(rec, 'kind');
  if (kind === 'squares') {
    const p = asRecord(own(rec, 'plates'), 'spec.light.plates');
    return {
      kind: 'squares',
      plates: {
        count: finiteNum(own(p, 'count'), 'plates.count', 0, 256),
        plateRadiusM: finiteNum(own(p, 'plateRadiusM'), 'plates.plateRadiusM', 1),
        angularLength: finiteNum(own(p, 'angularLength'), 'plates.angularLength', 0, Math.PI * 2),
        periodS: finiteNum(own(p, 'periodS'), 'plates.periodS', 1),
        phase: finiteNum(own(p, 'phase'), 'plates.phase'),
      },
    };
  }
  if (kind === 'orbital') {
    const o = asRecord(own(rec, 'orbit'), 'spec.light.orbit');
    return {
      kind: 'orbital',
      orbit: {
        tiltRad: finiteNum(own(o, 'tiltRad'), 'orbit.tiltRad', -Math.PI, Math.PI),
        dayLengthS: finiteNum(own(o, 'dayLengthS'), 'orbit.dayLengthS', 1),
        phase: finiteNum(own(o, 'phase'), 'orbit.phase'),
      },
    };
  }
  if (kind === 'artificial') {
    const a = asRecord(own(rec, 'artificial'), 'spec.light.artificial');
    const aKind = own(a, 'kind');
    if (aKind !== 'axis-line' && aKind !== 'track-sun') {
      throw new RangeError('spec.light.artificial.kind invalid');
    }
    return {
      kind: 'artificial',
      artificial: {
        kind: aKind,
        dayLengthS: finiteNum(own(a, 'dayLengthS'), 'artificial.dayLengthS', 1),
        phase: finiteNum(own(a, 'phase'), 'artificial.phase'),
        condition: finiteNum(own(a, 'condition'), 'artificial.condition', 0, 1),
      },
    };
  }
  throw new RangeError('spec.light.kind invalid');
}

function parseCondition(raw: unknown): Condition {
  if (raw === 'pristine' || raw === 'weathered' || raw === 'failing' || raw === 'wrecked') {
    return raw;
  }
  throw new RangeError('spec.condition invalid');
}

function parseRingSpec(raw: unknown): RingSpec {
  const s = asRecord(raw, 'spec');
  const star = asRecord(own(s, 'star'), 'spec.star');
  const atmo = asRecord(own(s, 'atmosphere'), 'spec.atmosphere');
  const ends = own(s, 'ends');
  const bands = own(s, 'bands');
  const generator = own(s, 'generator');
  return {
    gen: boundedStr(own(s, 'gen'), 'spec.gen', 32),
    name: boundedStr(own(s, 'name'), 'spec.name', 64),
    seed: parseSeedBigInt(own(s, 'seed')),
    ringClass: boundedStr(own(s, 'ringClass'), 'spec.ringClass', 32),
    radiusM: finiteNum(own(s, 'radiusM'), 'spec.radiusM', 100),
    widthM: finiteNum(own(s, 'widthM'), 'spec.widthM', 64),
    circumferenceM: finiteNum(own(s, 'circumferenceM'), 'spec.circumferenceM', 1_024),
    gravityG: finiteNum(own(s, 'gravityG'), 'spec.gravityG', 0.01, 20),
    spinMps: finiteNum(own(s, 'spinMps'), 'spec.spinMps', 0),
    rotationS: finiteNum(own(s, 'rotationS'), 'spec.rotationS', 0),
    star: {
      starClass: boundedStr(own(star, 'starClass'), 'star.starClass', 32),
      luminositySun: finiteNum(own(star, 'luminositySun'), 'star.luminositySun', 0),
      colorRGB: [...parseRgb(own(star, 'colorRGB'), 'star.colorRGB')],
      angularRadiusRad: finiteNum(
        own(star, 'angularRadiusRad'),
        'star.angularRadiusRad',
        0,
        Math.PI,
      ),
    },
    light: parseLightScheme(own(s, 'light')),
    oceanFraction: finiteNum(own(s, 'oceanFraction'), 'spec.oceanFraction', 0, 1),
    atmosphere: {
      density: finiteNum(own(atmo, 'density'), 'atmosphere.density', 0, 20),
      tintRGB: [...parseRgb(own(atmo, 'tintRGB'), 'atmosphere.tintRGB')],
      haze: finiteNum(own(atmo, 'haze'), 'atmosphere.haze', 0, 1),
    },
    condition: parseCondition(own(s, 'condition')),
    rimWallHeightM: finiteNum(own(s, 'rimWallHeightM'), 'spec.rimWallHeightM', 0),
    ends: ends === 'caps' || ends === 'rim' ? ends : DEFAULT_RING_ENDS,
    bands: bands !== undefined ? finiteNum(bands, 'spec.bands', 1, 16) : DEFAULT_RING_BANDS,
    generator:
      generator !== undefined
        ? boundedStr(generator, 'spec.generator', 48)
        : DEFAULT_WORLD_GENERATOR,
  };
}

function parseSidekickRef(raw: unknown, label: string): SidekickRef {
  const s = boundedStr(raw, label, 64);
  if (s === '@player' || s === '@target' || s.startsWith('@place:') || s.startsWith('feature:')) {
    return s as SidekickRef;
  }
  throw new RangeError(`${label} is not a valid SidekickRef`);
}

function parseBehaviour(raw: unknown, label: string): SidekickBehaviour {
  const b = asRecord(raw, label);
  const kind = own(b, 'kind');
  if (kind === 'follow') {
    return {
      kind: 'follow',
      keepDistM: finiteNum(own(b, 'keepDistM'), `${label}.keepDistM`, 1, 64),
    };
  }
  if (kind === 'go_to') {
    return { kind: 'go_to', to: parseSidekickRef(own(b, 'to'), `${label}.to`) };
  }
  if (kind === 'terraform') {
    const shape = own(b, 'shape');
    if (shape !== 'dig' && shape !== 'fill' && shape !== 'flatten' && shape !== 'smooth') {
      throw new RangeError(`${label}.shape invalid`);
    }
    return {
      kind: 'terraform',
      area: parseSidekickRef(own(b, 'area'), `${label}.area`),
      radiusM: finiteNum(own(b, 'radiusM'), `${label}.radiusM`, 0.5, 32),
      shape,
    };
  }
  if (kind === 'dig_down') {
    return {
      kind: 'dig_down',
      at: parseSidekickRef(own(b, 'at'), `${label}.at`),
      depthM: finiteNum(own(b, 'depthM'), `${label}.depthM`, 0.5, 32),
    };
  }
  if (kind === 'survey') {
    return {
      kind: 'survey',
      area: parseSidekickRef(own(b, 'area'), `${label}.area`),
      radiusM: finiteNum(own(b, 'radiusM'), `${label}.radiusM`, 1, 128),
    };
  }
  if (kind === 'wait' || kind === 'return') return { kind };
  throw new RangeError(`${label}.kind invalid`);
}

function parseTask(raw: unknown, ownerId: string, sidekickId: string, idx: number): SidekickTask {
  const t = asRecord(raw, `queue[${idx}]`);
  const taskOwner = boundedStr(own(t, 'ownerId'), `queue[${idx}].ownerId`, 64);
  const taskSk = boundedStr(own(t, 'sidekick'), `queue[${idx}].sidekick`, 128);
  if (taskOwner !== ownerId || taskSk !== sidekickId) {
    throw new RangeError(`queue[${idx}] ownerId or sidekick mismatch`);
  }
  return {
    ownerId,
    sidekick: sidekickId,
    id: boundedStr(own(t, 'id'), `queue[${idx}].id`, 64),
    commandId: boundedStr(own(t, 'commandId'), `queue[${idx}].commandId`, 64),
    behaviour: parseBehaviour(own(t, 'behaviour'), `queue[${idx}].behaviour`),
  };
}

/** Serializes a `SidekickSnapshot` into validated JSON-safe transport form (decimal uint64 seed + base64 areaEdits). */
export function encodeSidekickSnapshotWire(snapshot: SidekickSnapshot): Record<string, unknown> {
  return {
    spec: { ...snapshot.spec, seed: snapshot.spec.seed.toString() },
    state: snapshot.state,
    areaEditsBase64: bytesToBase64(snapshot.areaEdits),
  };
}

/** Strictly parses and validates a wire `SidekickSnapshot`, enforcing `ownerId` matching on state and every task. */
export function decodeSidekickSnapshotWire(
  raw: unknown,
  verifiedOwnerId: string,
): SidekickSnapshot {
  const top = asRecord(raw, 'snapshot');
  const spec = parseRingSpec(own(top, 'spec'));
  const st = asRecord(own(top, 'state'), 'snapshot.state');
  const stateOwner = boundedStr(own(st, 'ownerId'), 'state.ownerId', 64);
  if (stateOwner !== verifiedOwnerId) {
    throw new RangeError('snapshot ownerId does not match authenticated owner');
  }
  const identity = resolveSidekickIdentity(verifiedOwnerId, own(st, 'sidekick'));
  if (!identity) {
    throw new RangeError('snapshot sidekick id does not match authenticated owner');
  }
  const poseRec = asRecord(own(st, 'pose'), 'state.pose');
  const lookRec = asRecord(own(poseRec, 'look'), 'state.pose.look');
  const mode = own(st, 'mode');
  if (mode !== 'walk' && mode !== 'fly') throw new RangeError('state.mode invalid');
  const status = own(st, 'status');
  if (status !== 'idle' && status !== 'running' && status !== 'stuck' && status !== 'blocked') {
    throw new RangeError('state.status invalid');
  }
  const rawQueue = own(st, 'queue');
  if (!Array.isArray(rawQueue) || rawQueue.length > SIDEKICK_DO_MAX_QUEUE_LEN) {
    throw new RangeError(`state.queue must have <= ${SIDEKICK_DO_MAX_QUEUE_LEN} items`);
  }
  const queue: SidekickTask[] = rawQueue.map((item, i) =>
    parseTask(item, identity.ownerId, identity.sidekickId, i),
  );
  const rawB64 = own(top, 'areaEditsBase64');
  const rawBuf = own(top, 'areaEdits');
  const areaEdits =
    rawB64 !== undefined
      ? base64ToArrayBuffer(rawB64)
      : rawBuf instanceof ArrayBuffer
        ? rawBuf.slice(0)
        : new ArrayBuffer(0);
  // Validate packed binary framing upfront before touching DO storage.
  unpackAreaEditsBinary(areaEdits);
  const state: SidekickState = {
    ownerId: identity.ownerId,
    sidekick: identity.sidekickId,
    pose: {
      pos: parseRingPos(own(poseRec, 'pos'), 'state.pose.pos'),
      look: {
        yaw: finiteNum(own(lookRec, 'yaw'), 'state.pose.look.yaw'),
        pitch: finiteNum(own(lookRec, 'pitch'), 'state.pose.look.pitch', -Math.PI, Math.PI),
      },
    },
    mode,
    queue,
    status,
  };
  return { spec, state, areaEdits };
}

/** Parses optional validated ref -> RingPos coordinate bindings sent alongside a handoff snapshot. */
export function parseResolvedRefsMap(raw: unknown): SidekickResolvedRefsMap {
  if (raw === undefined || raw === null) return {};
  const rec = asRecord(raw, 'resolvedRefs');
  const keys = Object.keys(rec);
  if (keys.length > MAX_REF_MAP_ENTRIES) {
    throw new RangeError(`resolvedRefs exceeds limit ${MAX_REF_MAP_ENTRIES}`);
  }
  const out: Record<string, RingPos> = Object.create(null);
  for (const key of keys) {
    const safeRef = parseSidekickRef(key, 'resolvedRefs key');
    out[safeRef] = parseRingPos(own(rec, key), `resolvedRefs[${safeRef}]`);
  }
  return out;
}
