// Zero-copy packed Float32Array & lock-free SharedArrayBuffer seqlock codec for remote explorer
// and AI-Agent avatars (`net` Web Worker -> Render Worker `ExplorerAvatarsPass`).
// Eliminates per-frame structured-clone JS object arrays across worker boundaries while keeping
// exact `AvatarBridgeItem` fidelity for both live-presence numeric ids and custom test/preview ids.
import { decodeGesture, encodeGesture } from './gesture.ts';
import type { AvatarActorKind, AvatarBridgeItem, AvatarForm } from './render-bridge.ts';

/** Maximum remote avatars packed into a single bridge frame (matches `EXPLORER_AVATARS_MAX_BRIDGE_COUNT`). */
export const AVATAR_PACKED_MAX_COUNT = 64;

/** Float32 stride per avatar (12 × f32 = 48 bytes, 16-byte aligned). */
export const AVATAR_PACKED_STRIDE_FLOATS = 12;

/** Byte stride per packed avatar. */
export const AVATAR_PACKED_STRIDE_BYTES = AVATAR_PACKED_STRIDE_FLOATS * 4;

/** SharedArrayBuffer header size in 32-bit integers (8 × i32 = 32 bytes). */
export const AVATAR_SAB_HEADER_I32 = 8;

/** Total byte length of an avatar SharedArrayBuffer seqlock (32 B header + 64 × 48 B = 3,104 B). */
export const AVATAR_SAB_BYTES =
  AVATAR_SAB_HEADER_I32 * 4 + AVATAR_PACKED_MAX_COUNT * AVATAR_PACKED_STRIDE_BYTES;

const HDR_SEQ = 0;
const HDR_COUNT = 1;
const HDR_FLAGS = 2;
const HDR_RING_HASH = 3;

const STATE_ACTIVE = 1 << 0;
const STATE_HIDE_AGENTS = 1 << 1;
const STATE_REDUCED_MOTION = 1 << 2;
const STATE_VALID = 1 << 3;

const ITEM_FLAG_AGENT = 1 << 0;
const ITEM_FLAG_FORM_SHIFT = 1;
const ITEM_FLAG_FORM_MASK = 0x3;
const ITEM_FLAG_HAS_ACCENT = 1 << 3;
const ITEM_FLAG_GESTURE_SHIFT = 4;
const ITEM_FLAG_GESTURE_MASK = 0x3;

const NUMERIC_ID_RE = /^(human|agent):([1-9]\d{0,4})$/;

function unzero(v: number): number {
  return v === 0 ? 0 : v;
}

function clampFinite(value: number | undefined, lo: number, hi: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  const clamped = Math.min(Math.max(value, lo), hi);
  return clamped === 0 ? 0 : clamped;
}

/** Deterministic 32-bit FNV-1a hash of a `ringKey` stored in the SAB header for fast ring gating. */
export function hashAvatarRingKey(key: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h | 0;
}

function encodeForm(form: AvatarForm): number {
  if (form === 'flycycle') return 1;
  if (form === 'ship') return 2;
  return 0;
}

function decodeForm(code: number): AvatarForm {
  if (code === 1) return 'flycycle';
  if (code === 2) return 'ship';
  return 'explorer';
}

function parseNumericEntityId(id: string, actorKind: AvatarActorKind): number {
  const m = NUMERIC_ID_RE.exec(id);
  if (!m || m[1] !== actorKind) return 0;
  const n = Number(m[2]);
  return Number.isInteger(n) && n >= 1 && n <= 0xffff ? n : 0;
}

export interface PackedAvatarsResult {
  readonly data: Float32Array;
  readonly count: number;
  /** Non-null only when at least one item has a non-numeric custom id (e.g. preview/tests). */
  readonly ids: string[] | null;
}

/**
 * Packs `AvatarBridgeItem[]` into a tightly packed `Float32Array` (`12` floats / `48` B per item).
 * When all items use canonical live-presence ids (`human:<1..65535>` / `agent:<1..65535>`),
 * `ids` is `null` so zero string arrays cross the worker boundary.
 */
export function packAvatarsToFloat32(
  avatars: readonly AvatarBridgeItem[],
  target?: Float32Array,
): PackedAvatarsResult {
  const cap = Math.min(Array.isArray(avatars) ? avatars.length : 0, AVATAR_PACKED_MAX_COUNT);
  const data =
    target && target.length >= cap * AVATAR_PACKED_STRIDE_FLOATS
      ? target
      : new Float32Array(cap * AVATAR_PACKED_STRIDE_FLOATS);

  let count = 0;
  let customIds: string[] | null = null;

  for (let i = 0; i < cap; i++) {
    const item = avatars[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    if (typeof item.id !== 'string') continue;
    const id = item.id.trim().slice(0, 64);
    if (id.length === 0 || id === '__proto__' || id === 'constructor' || id === 'prototype') {
      continue;
    }
    const pos = item.pos;
    if (
      !pos ||
      typeof pos !== 'object' ||
      !Number.isFinite(pos.ts0) ||
      !Number.isFinite(pos.s) ||
      !Number.isFinite(pos.u) ||
      !Number.isFinite(pos.h)
    ) {
      continue;
    }

    const actorKind: AvatarActorKind = item.actorKind === 'agent' ? 'agent' : 'human';
    const form: AvatarForm =
      item.form === 'flycycle' || item.form === 'ship' ? item.form : 'explorer';
    const hasAccent = typeof item.accentHue === 'number' && Number.isFinite(item.accentHue);
    const entityId = parseNumericEntityId(id, actorKind);

    if (entityId === 0) {
      if (!customIds) {
        customIds = new Array<string>(count);
        for (let k = 0; k < count; k++) {
          const prevBase = k * AVATAR_PACKED_STRIDE_FLOATS;
          const prevFlags = data[prevBase + 9] ?? 0;
          const prevKind: AvatarActorKind = (prevFlags & ITEM_FLAG_AGENT) !== 0 ? 'agent' : 'human';
          const prevEntity = Math.round(data[prevBase + 11] ?? 0);
          customIds[k] = `${prevKind}:${prevEntity}`;
        }
      }
      customIds.push(id);
    } else if (customIds) {
      customIds.push(id);
    }

    const base = count * AVATAR_PACKED_STRIDE_FLOATS;
    const flags =
      (actorKind === 'agent' ? ITEM_FLAG_AGENT : 0) |
      (encodeForm(form) << ITEM_FLAG_FORM_SHIFT) |
      (hasAccent ? ITEM_FLAG_HAS_ACCENT : 0) |
      (encodeGesture(item.gesture) << ITEM_FLAG_GESTURE_SHIFT);

    data[base + 0] = unzero(pos.ts0);
    data[base + 1] = unzero(pos.s);
    data[base + 2] = unzero(pos.u);
    data[base + 3] = unzero(pos.h);
    data[base + 4] = clampFinite(item.yawRad, -1e6, 1e6, 0);
    data[base + 5] = clampFinite(item.pitchRad, -Math.PI * 0.49, Math.PI * 0.49, 0);
    data[base + 6] = clampFinite(item.velS, -2e5, 2e5, 0);
    data[base + 7] = clampFinite(item.velU, -2e5, 2e5, 0);
    data[base + 8] = clampFinite(item.velH, -2e5, 2e5, 0);
    data[base + 9] = flags;
    data[base + 10] = hasAccent ? clampFinite(item.accentHue, 0, 1, 0.5) : 0.5;
    data[base + 11] = entityId;
    count++;
  }

  return {
    data: target ? data : count === cap ? data : data.slice(0, count * AVATAR_PACKED_STRIDE_FLOATS),
    count,
    ids: customIds,
  };
}

/**
 * Decodes packed `Float32Array` avatar slots back into sanitized `AvatarBridgeItem[]` for
 * `ExplorerAvatarsPass.setAvatars(...)`.
 */
export function unpackAvatarsFromFloat32(
  data: Float32Array,
  rawCount: number,
  ids?: readonly string[] | null,
  floatOffset = 0,
): AvatarBridgeItem[] {
  if (!(data instanceof Float32Array) || !Number.isFinite(rawCount) || rawCount <= 0) {
    return [];
  }
  const safeOffset = Number.isInteger(floatOffset) && floatOffset >= 0 ? floatOffset : 0;
  const maxByLen = Math.floor(Math.max(0, data.length - safeOffset) / AVATAR_PACKED_STRIDE_FLOATS);
  const count = Math.min(Math.floor(rawCount), AVATAR_PACKED_MAX_COUNT, maxByLen);
  if (count <= 0) return [];

  const out: AvatarBridgeItem[] = [];
  for (let i = 0; i < count; i++) {
    const base = safeOffset + i * AVATAR_PACKED_STRIDE_FLOATS;
    const ts0 = data[base + 0] ?? Number.NaN;
    const s = data[base + 1] ?? Number.NaN;
    const u = data[base + 2] ?? Number.NaN;
    const h = data[base + 3] ?? Number.NaN;
    if (
      !Number.isFinite(ts0) ||
      !Number.isFinite(s) ||
      !Number.isFinite(u) ||
      !Number.isFinite(h)
    ) {
      continue;
    }

    const flags = Math.trunc(data[base + 9] ?? 0);
    const actorKind: AvatarActorKind = (flags & ITEM_FLAG_AGENT) !== 0 ? 'agent' : 'human';
    const form = decodeForm((flags >> ITEM_FLAG_FORM_SHIFT) & ITEM_FLAG_FORM_MASK);
    const hasAccent = (flags & ITEM_FLAG_HAS_ACCENT) !== 0;
    const entityId = Math.trunc(data[base + 11] ?? 0);

    let id: string;
    const rawCustom = Array.isArray(ids) ? ids[i] : undefined;
    if (typeof rawCustom === 'string') {
      const trimmed = rawCustom.trim().slice(0, 64);
      if (
        trimmed.length === 0 ||
        trimmed === '__proto__' ||
        trimmed === 'constructor' ||
        trimmed === 'prototype'
      ) {
        continue;
      }
      id = trimmed;
    } else if (entityId >= 1 && entityId <= 0xffff) {
      id = `${actorKind}:${entityId}`;
    } else {
      id = `${actorKind}:slot-${i}`;
    }

    out.push({
      id,
      actorKind,
      form,
      pos: { ts0: unzero(ts0), s: unzero(s), u: unzero(u), h: unzero(h) },
      yawRad: clampFinite(data[base + 4], -1e6, 1e6, 0),
      pitchRad: clampFinite(data[base + 5], -Math.PI * 0.49, Math.PI * 0.49, 0),
      velS: clampFinite(data[base + 6], -2e5, 2e5, 0),
      velU: clampFinite(data[base + 7], -2e5, 2e5, 0),
      velH: clampFinite(data[base + 8], -2e5, 2e5, 0),
      ...(hasAccent ? { accentHue: clampFinite(data[base + 10], 0, 1, 0.5) } : {}),
      ...decodeGesture((flags >> ITEM_FLAG_GESTURE_SHIFT) & ITEM_FLAG_GESTURE_MASK),
    });
  }
  return out;
}

/** True when `SharedArrayBuffer` + `Atomics` can be safely shared across workers (`COOP`/`COEP`). */
export function canUseAvatarSab(): boolean {
  if (typeof SharedArrayBuffer !== 'function' || typeof Atomics !== 'object') return false;
  if ((globalThis as { crossOriginIsolated?: unknown }).crossOriginIsolated !== true) return false;
  return true;
}

/** Allocates a zero-initialized `SharedArrayBuffer` seqlock for direct `net -> render` avatars. */
export function createAvatarSab(): SharedArrayBuffer | null {
  if (typeof SharedArrayBuffer !== 'function' || typeof Atomics !== 'object') return null;
  try {
    return new SharedArrayBuffer(AVATAR_SAB_BYTES);
  } catch {
    return null;
  }
}

export interface AvatarSabWriteOptions {
  readonly active?: boolean;
  readonly hideAgents?: boolean;
  readonly reducedMotion?: boolean;
}

export interface AvatarSabWriteResult {
  readonly count: number;
  readonly seq: number;
  readonly ids: string[] | null;
}

/**
 * Lock-free seqlock writer storing packed avatar floats directly into a `SharedArrayBuffer`.
 * Returns the written count, resulting even sequence number, and optional non-numeric id list.
 */
export function writeAvatarsToSab(
  sab: SharedArrayBuffer,
  ringKey: string,
  avatars: readonly AvatarBridgeItem[],
  opts: AvatarSabWriteOptions = {},
): AvatarSabWriteResult {
  if (!(sab instanceof SharedArrayBuffer) || sab.byteLength < AVATAR_SAB_BYTES) {
    return { count: 0, seq: 0, ids: null };
  }
  const i32 = new Int32Array(sab, 0, AVATAR_SAB_HEADER_I32);
  const f32 = new Float32Array(
    sab,
    AVATAR_SAB_HEADER_I32 * 4,
    AVATAR_PACKED_MAX_COUNT * AVATAR_PACKED_STRIDE_FLOATS,
  );

  // Odd sequence number signals writer in progress.
  Atomics.add(i32, HDR_SEQ, 1);
  const packed = packAvatarsToFloat32(avatars, f32);
  const stateFlags =
    (opts.active !== false ? STATE_ACTIVE : 0) |
    (opts.hideAgents === true ? STATE_HIDE_AGENTS : 0) |
    (opts.reducedMotion === true ? STATE_REDUCED_MOTION : 0) |
    (ringKey.length > 0 ? STATE_VALID : 0);
  Atomics.store(i32, HDR_COUNT, packed.count);
  Atomics.store(i32, HDR_FLAGS, stateFlags);
  Atomics.store(i32, HDR_RING_HASH, hashAvatarRingKey(ringKey));
  // Even sequence number publishes the consistent snapshot.
  const nextSeq = (Atomics.add(i32, HDR_SEQ, 1) + 1) | 0;
  return { count: packed.count, seq: nextSeq, ids: packed.ids };
}

/** Clears the shared avatar buffer seqlock atomically (0 active avatars). */
export function clearAvatarsSab(sab: SharedArrayBuffer, ringKey = ''): number {
  return writeAvatarsToSab(sab, ringKey, [], { active: true }).seq;
}

export interface AvatarSabSnapshot {
  readonly seq: number;
  readonly active: boolean;
  readonly hideAgents: boolean;
  readonly reducedMotion: boolean;
  readonly ringKeyHash: number;
  readonly avatars: AvatarBridgeItem[];
}

/**
 * Lock-free bounded seqlock reader decoding a consistent avatar snapshot from `SharedArrayBuffer`.
 * Returns `null` if the buffer is invalid, empty/uninitialized, mismatched, or contended past `maxTries`.
 */
export function readAvatarsFromSab(
  sab: SharedArrayBuffer,
  expectedRingKey: string | null,
  ids?: readonly string[] | null,
  scratch?: Float32Array,
  maxTries = 64,
): AvatarSabSnapshot | null {
  if (!(sab instanceof SharedArrayBuffer) || sab.byteLength < AVATAR_SAB_BYTES) return null;
  const i32 = new Int32Array(sab, 0, AVATAR_SAB_HEADER_I32);
  const f32 = new Float32Array(
    sab,
    AVATAR_SAB_HEADER_I32 * 4,
    AVATAR_PACKED_MAX_COUNT * AVATAR_PACKED_STRIDE_FLOATS,
  );
  const copyBuf =
    scratch && scratch.length >= AVATAR_PACKED_MAX_COUNT * AVATAR_PACKED_STRIDE_FLOATS
      ? scratch
      : new Float32Array(AVATAR_PACKED_MAX_COUNT * AVATAR_PACKED_STRIDE_FLOATS);
  const tries = Math.max(1, Math.min(256, Math.floor(maxTries)));
  const expectedHash = expectedRingKey ? hashAvatarRingKey(expectedRingKey) : null;

  for (let attempt = 0; attempt < tries; attempt++) {
    const seq1 = Atomics.load(i32, HDR_SEQ);
    if ((seq1 & 1) !== 0) continue;
    const rawCount = Atomics.load(i32, HDR_COUNT);
    const stateFlags = Atomics.load(i32, HDR_FLAGS);
    const ringKeyHash = Atomics.load(i32, HDR_RING_HASH);
    const count = Math.max(0, Math.min(AVATAR_PACKED_MAX_COUNT, rawCount));
    const floatsToRead = count * AVATAR_PACKED_STRIDE_FLOATS;
    for (let i = 0; i < floatsToRead; i++) {
      copyBuf[i] = f32[i] ?? 0;
    }
    const seq2 = Atomics.load(i32, HDR_SEQ);
    if (seq1 !== seq2) continue;

    const valid = (stateFlags & STATE_VALID) !== 0;
    if (!valid || (expectedHash !== null && ringKeyHash !== expectedHash)) {
      return {
        seq: seq2,
        active: (stateFlags & STATE_ACTIVE) !== 0,
        hideAgents: (stateFlags & STATE_HIDE_AGENTS) !== 0,
        reducedMotion: (stateFlags & STATE_REDUCED_MOTION) !== 0,
        ringKeyHash,
        avatars: [],
      };
    }

    return {
      seq: seq2,
      active: (stateFlags & STATE_ACTIVE) !== 0,
      hideAgents: (stateFlags & STATE_HIDE_AGENTS) !== 0,
      reducedMotion: (stateFlags & STATE_REDUCED_MOTION) !== 0,
      ringKeyHash,
      avatars: count > 0 ? unpackAvatarsFromFloat32(copyBuf, count, ids, 0) : [],
    };
  }

  return null;
}
