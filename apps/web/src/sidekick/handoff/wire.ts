// Wire codecs, defensive JSON validators, and task-area volume filtering matching SidekickDO (#4879).
import {
  deltaPosS,
  type RingPos,
  type SidekickEvent,
  type SidekickState,
  type SidekickTask,
} from '@arcward/core';
import {
  chunksAround0,
  type RingContext,
  VOLUME_CHUNK_VOXELS,
  VOLUME_VOXEL_M,
  type VolumeBrushOp,
  type VolumeChunkKey,
  type VolumeStore,
} from '@arcward/worldgen';
import type {
  AckTransportResult,
  HandoffRequestPayload,
  HandoffTransportResult,
  SidekickLease,
  SidekickRecordedOp,
  SidekickStopReason,
  StatusTransportResult,
  TakeBackTransportResult,
} from './types.ts';

const AREA_EDITS_MAGIC = 0x44454b41; // 'AKED' little-endian
const AREA_EDITS_VERSION = 1;
const AREA_EDITS_HEADER_BYTES = 12;
const MAX_CHUNKS = 4_096;
const CHUNK_SPAN_M = VOLUME_CHUNK_VOXELS * VOLUME_VOXEL_M;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const STOP_REASONS = new Set<string>([
  'none',
  'completed',
  'stuck',
  'blocked',
  'cap_cpu',
  'cap_wall',
  'revoked',
  'expired',
]);

function isPlainObj(v: unknown): v is Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  for (const key of Object.getOwnPropertyNames(v)) {
    if (FORBIDDEN_KEYS.has(key)) return false;
  }
  return true;
}

function own(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

export function bytesToBase64(bytes: ArrayBuffer | Uint8Array): string {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (u8.byteLength === 0) return '';
  let bin = '';
  const step = 0x8000;
  for (let i = 0; i < u8.length; i += step) {
    bin += String.fromCharCode(...u8.subarray(i, Math.min(i + step, u8.length)));
  }
  return btoa(bin);
}

export function base64ToArrayBuffer(raw: unknown): ArrayBuffer {
  if (typeof raw !== 'string') throw new RangeError('expected base64 string');
  if (raw.length === 0) return new ArrayBuffer(0);
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(raw) || raw.length % 4 !== 0) {
    throw new RangeError('invalid base64 payload');
  }
  const bin = atob(raw);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}

export function packAreaEditsBinary(chunks: readonly ArrayBuffer[]): ArrayBuffer {
  if (chunks.length > MAX_CHUNKS) throw new RangeError(`chunk count exceeds limit ${MAX_CHUNKS}`);
  let totalBytes = AREA_EDITS_HEADER_BYTES;
  for (let i = 0; i < chunks.length; i++) {
    const buf = chunks[i];
    if (!(buf instanceof ArrayBuffer)) throw new RangeError(`chunk[${i}] must be ArrayBuffer`);
    totalBytes += 4 + buf.byteLength;
  }
  const out = new ArrayBuffer(totalBytes);
  const view = new DataView(out);
  const bytes = new Uint8Array(out);
  view.setUint32(0, AREA_EDITS_MAGIC, true);
  view.setUint32(4, AREA_EDITS_VERSION, true);
  view.setUint32(8, chunks.length, true);
  let offset = AREA_EDITS_HEADER_BYTES;
  for (const chunk of chunks) {
    view.setUint32(offset, chunk.byteLength, true);
    offset += 4;
    bytes.set(new Uint8Array(chunk), offset);
    offset += chunk.byteLength;
  }
  return out;
}

export function unpackAreaEditsBinary(buf: ArrayBuffer): { version: 1; chunks: ArrayBuffer[] } {
  if (!(buf instanceof ArrayBuffer)) throw new RangeError('areaEdits must be ArrayBuffer');
  if (buf.byteLength === 0) return { version: 1, chunks: [] };
  if (buf.byteLength < AREA_EDITS_HEADER_BYTES) throw new RangeError('areaEdits header truncated');
  const view = new DataView(buf);
  if (
    view.getUint32(0, true) !== AREA_EDITS_MAGIC ||
    view.getUint32(4, true) !== AREA_EDITS_VERSION
  ) {
    throw new RangeError('areaEdits header mismatch');
  }
  const count = view.getUint32(8, true);
  if (count > MAX_CHUNKS) throw new RangeError(`areaEdits chunk count exceeds ${MAX_CHUNKS}`);
  let offset = AREA_EDITS_HEADER_BYTES;
  const chunks: ArrayBuffer[] = [];
  for (let i = 0; i < count; i++) {
    if (offset + 4 > buf.byteLength) throw new RangeError('areaEdits chunk header truncated');
    const len = view.getUint32(offset, true);
    offset += 4;
    if (offset + len > buf.byteLength) throw new RangeError('areaEdits chunk payload truncated');
    chunks.push(buf.slice(offset, offset + len));
    offset += len;
  }
  if (offset !== buf.byteLength) throw new RangeError('areaEdits trailing bytes');
  return { version: 1, chunks };
}

interface AreaCircle {
  readonly pos: RingPos;
  readonly radiusM: number;
}

function collectTaskAreas(
  tasks: readonly SidekickTask[],
  resolvedRefs: Readonly<Record<string, RingPos>>,
  fallbackOrigin: RingPos,
  marginM: number,
): AreaCircle[] {
  const areas: AreaCircle[] = [];
  const halfChunkDiag = CHUNK_SPAN_M * 0.87;
  for (const task of tasks) {
    const b = task.behaviour;
    if (b.kind === 'terraform') {
      const pos = resolvedRefs[b.area] ?? fallbackOrigin;
      areas.push({ pos, radiusM: Math.max(2, b.radiusM) + marginM + halfChunkDiag });
    } else if (b.kind === 'dig_down') {
      const pos = resolvedRefs[b.at] ?? fallbackOrigin;
      areas.push({ pos, radiusM: Math.max(4, b.depthM) + marginM + halfChunkDiag });
    } else if (b.kind === 'survey') {
      const pos = resolvedRefs[b.area] ?? fallbackOrigin;
      areas.push({ pos, radiusM: Math.max(4, b.radiusM) + marginM + halfChunkDiag });
    } else if (b.kind === 'go_to') {
      const pos = resolvedRefs[b.to] ?? fallbackOrigin;
      areas.push({ pos, radiusM: marginM + halfChunkDiag });
    }
  }
  if (areas.length === 0) {
    areas.push({ pos: fallbackOrigin, radiusM: marginM + halfChunkDiag });
  }
  return areas;
}

function chunkCenterPos(key: VolumeChunkKey): RingPos {
  return {
    ts0: 0,
    s: (key.cs + 0.5) * CHUNK_SPAN_M,
    u: (key.cu + 0.5) * CHUNK_SPAN_M,
    h: (key.ch + 0.5) * CHUNK_SPAN_M,
  };
}

/**
 * Packs ONLY edited volume chunks intersecting the queued tasks' bounding regions + `marginM`
 * into an `AKED` v1 `ArrayBuffer` (Design 39 §7, `#4879`).
 */
export function exportAreaEditsForTasks(
  store: VolumeStore,
  ctx: RingContext,
  tasks: readonly SidekickTask[],
  resolvedRefs: Readonly<Record<string, RingPos>>,
  fallbackOrigin: RingPos,
  marginM = 16,
): ArrayBuffer {
  const keys = store.listEditedChunks();
  if (keys.length === 0) return packAreaEditsBinary([]);
  const areas = collectTaskAreas(tasks, resolvedRefs, fallbackOrigin, Math.max(4, marginM));
  const circumferenceM = chunksAround0(ctx) * CHUNK_SPAN_M;
  const selected: ArrayBuffer[] = [];

  for (const key of keys) {
    const center = chunkCenterPos(key);
    const inScope = areas.some((area) => {
      const ds = deltaPosS(area.pos, center, circumferenceM);
      const du = center.u - area.pos.u;
      const dh = center.h - area.pos.h;
      return Math.hypot(ds, du, dh) <= area.radiusM;
    });
    if (inScope) selected.push(store.packChunk(key));
  }
  return packAreaEditsBinary(selected);
}

export function encodeHandoffRequestBody(payload: HandoffRequestPayload): string {
  return JSON.stringify({
    worldScope: payload.worldScope,
    leaseVersion: payload.leaseVersion,
    snapshot: {
      spec: { ...payload.snapshot.spec, seed: payload.snapshot.spec.seed.toString() },
      state: payload.snapshot.state,
      areaEditsBase64: bytesToBase64(payload.snapshot.areaEdits),
    },
    resolvedRefs: payload.resolvedRefs,
  });
}

function decodeLease(raw: unknown): SidekickLease | null {
  if (!isPlainObj(raw)) return null;
  const holder = own(raw, 'holder');
  const version = own(raw, 'version');
  const ownerId = own(raw, 'ownerId');
  const updatedAtMs = own(raw, 'updatedAtMs');
  if (
    (holder !== 'client' && holder !== 'server') ||
    typeof version !== 'number' ||
    !Number.isSafeInteger(version) ||
    version < 0 ||
    typeof ownerId !== 'string' ||
    typeof updatedAtMs !== 'number' ||
    !Number.isFinite(updatedAtMs)
  ) {
    return null;
  }
  return { holder, version, ownerId, updatedAtMs };
}

export function decodeHandoffResponse(raw: unknown, status: number): HandoffTransportResult {
  if (!isPlainObj(raw)) return { ok: false, status, code: 'invalid_response' };
  const lease = decodeLease(own(raw, 'lease')) ?? undefined;
  if (own(raw, 'ok') !== true) {
    const code =
      typeof own(raw, 'code') === 'string' ? (own(raw, 'code') as string) : `http_${status}`;
    return { ok: false, status, code, lease };
  }
  const active = Boolean(own(raw, 'active'));
  const accepted = own(raw, 'acceptedTasks');
  return {
    ok: true,
    lease,
    active,
    acceptedTasks: typeof accepted === 'number' && Number.isFinite(accepted) ? accepted : 0,
  };
}

export function decodeStatusResponse(raw: unknown, status: number): StatusTransportResult {
  if (!isPlainObj(raw) || own(raw, 'ok') !== true) {
    const code =
      isPlainObj(raw) && typeof own(raw, 'code') === 'string'
        ? (own(raw, 'code') as string)
        : `http_${status}`;
    return { ok: false, status, code };
  }
  const stopRaw = own(raw, 'stopReason');
  return {
    ok: true,
    empty: Boolean(own(raw, 'empty')),
    active: Boolean(own(raw, 'active')),
    lease: decodeLease(own(raw, 'lease')) ?? undefined,
    stopReason:
      typeof stopRaw === 'string' && STOP_REASONS.has(stopRaw)
        ? (stopRaw as SidekickStopReason)
        : undefined,
    pendingTasks:
      typeof own(raw, 'pendingTasks') === 'number'
        ? (own(raw, 'pendingTasks') as number)
        : undefined,
    completedOps:
      typeof own(raw, 'completedOps') === 'number'
        ? (own(raw, 'completedOps') as number)
        : undefined,
  };
}

function decodeRecordedOp(raw: unknown): SidekickRecordedOp | null {
  if (!isPlainObj(raw)) return null;
  const seq = own(raw, 'seq');
  const tick = own(raw, 'tick');
  const taskId = own(raw, 'taskId');
  const commandId = own(raw, 'commandId');
  const author = own(raw, 'author');
  const op = own(raw, 'op');
  if (
    typeof seq !== 'number' ||
    !Number.isSafeInteger(seq) ||
    seq < 1 ||
    typeof tick !== 'number' ||
    !Number.isFinite(tick) ||
    typeof taskId !== 'string' ||
    typeof commandId !== 'string' ||
    typeof author !== 'string' ||
    !isPlainObj(op)
  ) {
    return null;
  }
  return {
    seq,
    tick,
    taskId,
    commandId,
    author,
    authorKind: 'agent',
    op: op as unknown as VolumeBrushOp,
    hitFoundation: Boolean(own(raw, 'hitFoundation')),
    clampedVoxels:
      typeof own(raw, 'clampedVoxels') === 'number' ? (own(raw, 'clampedVoxels') as number) : 0,
  };
}

export function decodeTakeBackResponse(raw: unknown, status: number): TakeBackTransportResult {
  if (!isPlainObj(raw)) return { ok: false, status, code: 'invalid_response' };
  const lease = decodeLease(own(raw, 'lease'));
  if (own(raw, 'ok') !== true || !lease) {
    const code =
      typeof own(raw, 'code') === 'string' ? (own(raw, 'code') as string) : `http_${status}`;
    return { ok: false, status, code, lease: lease ?? undefined };
  }
  const stopRaw = own(raw, 'stopReason');
  const stopReason: SidekickStopReason =
    typeof stopRaw === 'string' && STOP_REASONS.has(stopRaw)
      ? (stopRaw as SidekickStopReason)
      : 'revoked';
  const opsRaw = own(raw, 'ops');
  const ops: SidekickRecordedOp[] = [];
  if (Array.isArray(opsRaw)) {
    for (const item of opsRaw) {
      const parsed = decodeRecordedOp(item);
      if (parsed) ops.push(parsed);
    }
  }
  const eventsRaw = own(raw, 'events');
  const events: SidekickEvent[] = Array.isArray(eventsRaw)
    ? (eventsRaw.filter((e) => isPlainObj(e)) as unknown as SidekickEvent[])
    : [];
  let finalAreaEdits = new ArrayBuffer(0);
  const b64 = own(raw, 'finalAreaEditsBase64');
  if (typeof b64 === 'string') {
    try {
      finalAreaEdits = base64ToArrayBuffer(b64);
    } catch {
      return { ok: false, status: 422, code: 'invalid_area_edits' };
    }
  }
  const stRaw = own(raw, 'state');
  const seedRaw = own(raw, 'specSeed');
  return {
    ok: true,
    lease,
    stopReason,
    specSeed: typeof seedRaw === 'string' ? seedRaw : null,
    state: isPlainObj(stRaw) ? (stRaw as unknown as SidekickState) : null,
    ops,
    events,
    finalAreaEdits,
  };
}

export function decodeAckResponse(raw: unknown, status: number): AckTransportResult {
  if (!isPlainObj(raw) || own(raw, 'ok') !== true) {
    const code =
      isPlainObj(raw) && typeof own(raw, 'code') === 'string'
        ? (own(raw, 'code') as string)
        : `http_${status}`;
    return { ok: false, status, code };
  }
  return {
    ok: true,
    purged: Boolean(own(raw, 'purged')),
    lease: decodeLease(own(raw, 'lease')) ?? undefined,
  };
}
