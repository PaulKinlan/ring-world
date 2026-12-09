// Temporary local mirror matching PR 1/3 (`packages/sim/src/markings/**`) and PR 2/3
// (`packages/render/src/world-markings/**`) while those PRs merge onto `origin/main`
// (AGENTS.md: "Being expansive and unblocking progress" #2).
// Replaced by direct `@arcward/sim` and `@arcward/render` imports before PR 3/3 is marked ready.
import {
  absS,
  deltaPosS,
  type MaterialId,
  normalisePos,
  type RingKey,
  type RingPos,
  type RingSpec,
} from '@arcward/core';
import { digRaycastView } from '@arcward/sim';
import {
  baseDensityAt,
  type RingContext,
  sampleVolumeInto,
  type VolumeSample,
  type VolumeStore,
} from '@arcward/worldgen';

export interface MarkingFeatureSource {
  featuresNear(spec: RingSpec, pos: RingPos, radiusM: number): readonly { readonly pos: RingPos }[];
}

function viewDirection(yaw: number, pitch: number): readonly [number, number, number] {
  const cp = Math.cos(pitch);
  return [cp * Math.cos(yaw), cp * Math.sin(yaw), Math.sin(pitch)];
}

export const WORLD_MARKINGS_FLAG = 'world-markings';
export const MARKING_MIN_RADIUS_M = 0.2;
export const MARKING_MAX_RADIUS_M = 1.5;
export const MARKING_DEFAULT_RADIUS_M = 0.55;
export const MAX_MARKING_REACH_M = 8;
export const MARKING_CELL_SIZE_M = 2000;
export const MAX_MARKINGS_PER_CELL = 32;
export const MAX_MARKINGS_PER_RING = 256;
export const MARKING_PROTECTED_RADIUS_M = 25;
export const MARKING_PLACE_COOLDOWN_TICKS = 60;
export const MARKING_EXPOSED_WEATHERING_S = 172_800;
export const MARKING_SHELTER_WEATHERING_SCALE = 0.1;
export const MARKING_AUTHOR_LOCAL = 'local';
export const MARKING_SNAPSHOT_VERSION = 1;
export const MARKING_MAX_OP_HISTORY = 1024;

export type Vec3 = readonly [number, number, number];

export const MARKING_STAMPS = [
  'handprint',
  'arrow',
  'water-tally',
  'camp-tally',
  'danger-tally',
  'arch-motif',
  'eclipse-motif',
  'flora-silhouette',
  'glyph-water',
  'glyph-station',
  'glyph-passage',
  'glyph-plates',
  'glyph-foundation',
  'glyph-shelter',
  'glyph-danger',
  'glyph-star',
] as const;

export type MarkingStampId = (typeof MARKING_STAMPS)[number];

export const MARKING_PIGMENTS = [
  'ochre',
  'chalk',
  'charcoal',
  'copper-oxide',
  'iron-red',
  'spore-ink',
] as const;

export type MarkingPigmentId = (typeof MARKING_PIGMENTS)[number];

export interface MarkingStampMeta {
  readonly id: MarkingStampId;
  readonly atlasIndex: number;
  readonly label: string;
}

export interface MarkingPigmentSpec {
  readonly id: MarkingPigmentId;
  readonly label: string;
  readonly linearRgb: readonly [number, number, number];
  readonly roughness: number;
  readonly emissiveRgb: readonly [number, number, number];
}

export const MARKING_STAMP_META: Readonly<Record<MarkingStampId, MarkingStampMeta>> = {
  handprint: { id: 'handprint', atlasIndex: 0, label: 'Handprint' },
  arrow: { id: 'arrow', atlasIndex: 1, label: 'Arrow' },
  'water-tally': { id: 'water-tally', atlasIndex: 2, label: 'Water Tally' },
  'camp-tally': { id: 'camp-tally', atlasIndex: 3, label: 'Camp Tally' },
  'danger-tally': { id: 'danger-tally', atlasIndex: 4, label: 'Danger Tally' },
  'arch-motif': { id: 'arch-motif', atlasIndex: 5, label: 'Ring Arch' },
  'eclipse-motif': { id: 'eclipse-motif', atlasIndex: 6, label: 'Eclipse' },
  'flora-silhouette': { id: 'flora-silhouette', atlasIndex: 7, label: 'Flora' },
  'glyph-water': { id: 'glyph-water', atlasIndex: 8, label: 'Glyph: Water' },
  'glyph-station': { id: 'glyph-station', atlasIndex: 9, label: 'Glyph: Station' },
  'glyph-passage': { id: 'glyph-passage', atlasIndex: 10, label: 'Glyph: Passage' },
  'glyph-plates': { id: 'glyph-plates', atlasIndex: 11, label: 'Glyph: Plates' },
  'glyph-foundation': { id: 'glyph-foundation', atlasIndex: 12, label: 'Glyph: Foundation' },
  'glyph-shelter': { id: 'glyph-shelter', atlasIndex: 13, label: 'Glyph: Shelter' },
  'glyph-danger': { id: 'glyph-danger', atlasIndex: 14, label: 'Glyph: Caution' },
  'glyph-star': { id: 'glyph-star', atlasIndex: 15, label: 'Glyph: Star' },
};

export const MARKING_PIGMENT_SPECS: Readonly<Record<MarkingPigmentId, MarkingPigmentSpec>> = {
  ochre: {
    id: 'ochre',
    label: 'Mineral Ochre',
    linearRgb: [0.58, 0.31, 0.09],
    roughness: 0.92,
    emissiveRgb: [0, 0, 0],
  },
  chalk: {
    id: 'chalk',
    label: 'Limestone Chalk',
    linearRgb: [0.78, 0.76, 0.71],
    roughness: 0.96,
    emissiveRgb: [0, 0, 0],
  },
  charcoal: {
    id: 'charcoal',
    label: 'Soot Charcoal',
    linearRgb: [0.045, 0.045, 0.048],
    roughness: 0.97,
    emissiveRgb: [0, 0, 0],
  },
  'copper-oxide': {
    id: 'copper-oxide',
    label: 'Copper Oxide',
    linearRgb: [0.14, 0.46, 0.39],
    roughness: 0.88,
    emissiveRgb: [0, 0, 0],
  },
  'iron-red': {
    id: 'iron-red',
    label: 'Hematite Red',
    linearRgb: [0.49, 0.11, 0.08],
    roughness: 0.91,
    emissiveRgb: [0, 0, 0],
  },
  'spore-ink': {
    id: 'spore-ink',
    label: 'Cave Spore-Ink',
    linearRgb: [0.22, 0.64, 0.56],
    roughness: 0.82,
    emissiveRgb: [0.18, 0.85, 0.72],
  },
};

const STAMP_MAP = new Map<string, MarkingStampMeta>(
  MARKING_STAMPS.map((id) => [id, MARKING_STAMP_META[id]]),
);
const PIGMENT_MAP = new Map<string, MarkingPigmentSpec>(
  MARKING_PIGMENTS.map((id) => [id, MARKING_PIGMENT_SPECS[id]]),
);

export function isValidStampId(raw: unknown): raw is MarkingStampId {
  return typeof raw === 'string' && STAMP_MAP.has(raw);
}

export function isValidPigmentId(raw: unknown): raw is MarkingPigmentId {
  return typeof raw === 'string' && PIGMENT_MAP.has(raw);
}

export function stampMeta(id: MarkingStampId): MarkingStampMeta {
  return MARKING_STAMP_META[id];
}

export function pigmentSpec(id: MarkingPigmentId): MarkingPigmentSpec {
  return MARKING_PIGMENT_SPECS[id];
}

export interface WorldMarkingRecord {
  readonly id: string;
  readonly pos: RingPos;
  readonly normal: Vec3;
  readonly tangent: Vec3;
  readonly radiusM: number;
  readonly stampId: MarkingStampId;
  readonly pigment: MarkingPigmentId;
  readonly sheltered: boolean;
  readonly author: string;
  readonly createdSimS: number;
  readonly seq: number;
}

export type WorldMarkingOp =
  | {
      readonly kind: 'stamp';
      readonly seq: number;
      readonly author: string;
      readonly simTimeS: number;
      readonly id: string;
      readonly pos: RingPos;
      readonly normal: Vec3;
      readonly tangent: Vec3;
      readonly radiusM: number;
      readonly stampId: MarkingStampId;
      readonly pigment: MarkingPigmentId;
      readonly sheltered: boolean;
    }
  | {
      readonly kind: 'erase';
      readonly seq: number;
      readonly author: string;
      readonly simTimeS: number;
      readonly id: string;
    };

export interface WorldMarkingSnapshot {
  readonly version: typeof MARKING_SNAPSHOT_VERSION;
  readonly ringKey: RingKey;
  readonly nextSeq: number;
  readonly markings: readonly WorldMarkingRecord[];
  readonly ops: readonly WorldMarkingOp[];
}

export interface VisibleWorldMarking {
  readonly record: WorldMarkingRecord;
  readonly distM: number;
  readonly weathering: number;
}

export interface MarkingSurfaceSample {
  readonly hit: boolean;
  readonly pos: RingPos;
  readonly normal: Vec3;
  readonly tangent: Vec3;
  readonly distM: number;
  readonly material: MaterialId;
  readonly sheltered: boolean;
  readonly rejectedWater: boolean;
}

export interface StampMarkingRequest {
  readonly pos: RingPos;
  readonly normal: Vec3;
  readonly tangent: Vec3;
  readonly radiusM?: number;
  readonly stampId: MarkingStampId;
  readonly pigment: MarkingPigmentId;
  readonly sheltered: boolean;
  readonly author?: string;
}

export type MarkingRejectReason =
  | 'disabled'
  | 'no-ring'
  | 'invalid-stamp'
  | 'invalid-pigment'
  | 'invalid-pos'
  | 'invalid-frame'
  | 'invalid-radius'
  | 'out-of-reach'
  | 'out-of-bounds'
  | 'protected-zone'
  | 'cell-cap'
  | 'ring-cap'
  | 'cooldown';

export interface MarkingValidationContext {
  readonly spec: RingSpec;
  readonly playerPos: RingPos;
  readonly tick: number;
  readonly lastPlaceTick: number;
  readonly featureSource: MarkingFeatureSource | null;
  readonly spawnAnchor: RingPos | null;
}

/** Render decal item mirroring PR 2/3 (`@arcward/render` `WorldMarkingRenderItem`). */
export interface WorldMarkingRenderItem {
  readonly id: string;
  readonly pos: RingPos;
  readonly normal: Vec3;
  readonly tangent: Vec3;
  readonly radiusM: number;
  readonly stampIndex: number;
  readonly pigment: MarkingPigmentId;
  readonly weathering: number;
  readonly sheltered?: boolean;
}

function isFinitePos(pos: unknown): pos is RingPos {
  if (!pos || typeof pos !== 'object') return false;
  const p = pos as Partial<RingPos>;
  return (
    typeof p.ts0 === 'number' &&
    Number.isFinite(p.ts0) &&
    typeof p.s === 'number' &&
    Number.isFinite(p.s) &&
    typeof p.u === 'number' &&
    Number.isFinite(p.u) &&
    typeof p.h === 'number' &&
    Number.isFinite(p.h)
  );
}

function normalizeFiniteUnit(raw: unknown): Vec3 | null {
  if (!Array.isArray(raw) || raw.length !== 3) return null;
  const [x, y, z] = raw as unknown[];
  if (
    typeof x !== 'number' ||
    typeof y !== 'number' ||
    typeof z !== 'number' ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(z)
  ) {
    return null;
  }
  const len = Math.sqrt(x * x + y * y + z * z);
  if (!Number.isFinite(len) || len < 0.95 || len > 1.05) return null;
  return [x / len, y / len, z / len];
}

function validateOrthonormalFrame(
  normalRaw: unknown,
  tangentRaw: unknown,
): { normal: Vec3; tangent: Vec3 } | null {
  const normal = normalizeFiniteUnit(normalRaw);
  const tangent = normalizeFiniteUnit(tangentRaw);
  if (!normal || !tangent) return null;
  const dot = normal[0] * tangent[0] + normal[1] * tangent[1] + normal[2] * tangent[2];
  if (!Number.isFinite(dot) || Math.abs(dot) > 0.1) return null;
  const tx = tangent[0] - dot * normal[0];
  const ty = tangent[1] - dot * normal[1];
  const tz = tangent[2] - dot * normal[2];
  const tLen = Math.sqrt(tx * tx + ty * ty + tz * tz);
  if (!Number.isFinite(tLen) || tLen <= 1e-6) return null;
  return { normal, tangent: [tx / tLen, ty / tLen, tz / tLen] };
}

export function markingCellKey(pos: RingPos, circumferenceM: number): string {
  const norm = normalisePos(pos, circumferenceM);
  const cellS = Math.floor(absS(norm) / MARKING_CELL_SIZE_M);
  const cellU = Math.floor(norm.u / MARKING_CELL_SIZE_M);
  return `${cellS}:${cellU}`;
}

export function computeWeathering(
  record: Pick<WorldMarkingRecord, 'createdSimS' | 'sheltered'>,
  simTimeS: number,
): number {
  if (!Number.isFinite(simTimeS) || !Number.isFinite(record.createdSimS)) return 0;
  const elapsed = simTimeS - record.createdSimS;
  if (elapsed <= 0) return 0;
  const rate = record.sheltered ? MARKING_SHELTER_WEATHERING_SCALE : 1;
  return Math.min((elapsed * rate) / MARKING_EXPOSED_WEATHERING_S, 1);
}

function distance3M(a: RingPos, b: RingPos, circumferenceM: number): number {
  const ds = deltaPosS(a, b, circumferenceM);
  const du = b.u - a.u;
  const dh = b.h - a.h;
  return Math.sqrt(ds * ds + du * du + dh * dh);
}

function distanceHorizM(a: RingPos, b: RingPos, circumferenceM: number): number {
  const ds = deltaPosS(a, b, circumferenceM);
  const du = b.u - a.u;
  return Math.sqrt(ds * ds + du * du);
}

export function validateMarkingPlacement(
  log: RingMarkingLog,
  req: StampMarkingRequest,
  ctx: MarkingValidationContext,
): MarkingRejectReason | null {
  if (!isValidStampId(req.stampId)) return 'invalid-stamp';
  if (!isValidPigmentId(req.pigment)) return 'invalid-pigment';
  if (!isFinitePos(req.pos)) return 'invalid-pos';
  if (!validateOrthonormalFrame(req.normal, req.tangent)) return 'invalid-frame';
  const radiusM = req.radiusM ?? MARKING_DEFAULT_RADIUS_M;
  if (
    typeof radiusM !== 'number' ||
    !Number.isFinite(radiusM) ||
    radiusM < MARKING_MIN_RADIUS_M ||
    radiusM > MARKING_MAX_RADIUS_M
  ) {
    return 'invalid-radius';
  }
  const C = ctx.spec.circumferenceM;
  const halfW = ctx.spec.widthM * 0.5;
  if (!(C > 0) || !Number.isFinite(C) || !(halfW > 0) || !Number.isFinite(halfW)) {
    return 'out-of-bounds';
  }
  if (Math.abs(req.pos.u) > halfW) return 'out-of-bounds';
  if (!isFinitePos(ctx.playerPos)) return 'out-of-reach';
  const reach = distance3M(ctx.playerPos, req.pos, C);
  if (!Number.isFinite(reach) || reach > MAX_MARKING_REACH_M + 1e-4) return 'out-of-reach';
  if (ctx.tick - ctx.lastPlaceTick < MARKING_PLACE_COOLDOWN_TICKS) return 'cooldown';
  if (log.count >= MAX_MARKINGS_PER_RING) return 'ring-cap';
  if (log.cellCount(markingCellKey(req.pos, C)) >= MAX_MARKINGS_PER_CELL) return 'cell-cap';
  if (ctx.spawnAnchor && isFinitePos(ctx.spawnAnchor)) {
    if (distanceHorizM(req.pos, ctx.spawnAnchor, C) < MARKING_PROTECTED_RADIUS_M) {
      return 'protected-zone';
    }
  }
  if (ctx.featureSource) {
    const nearby = ctx.featureSource.featuresNear(ctx.spec, req.pos, MARKING_PROTECTED_RADIUS_M);
    for (const f of nearby) {
      if (distanceHorizM(req.pos, f.pos, C) < MARKING_PROTECTED_RADIUS_M) {
        return 'protected-zone';
      }
    }
  }
  return null;
}

export class RingMarkingLog {
  readonly ringKey: RingKey;
  #nextSeq = 1;
  #records = new Map<string, WorldMarkingRecord>();
  #recordCells = new Map<string, string>();
  #cellCounts = new Map<string, number>();
  #ops: WorldMarkingOp[] = [];

  constructor(ringKey: RingKey) {
    this.ringKey = ringKey;
  }

  get count(): number {
    return this.#records.size;
  }

  cellCount(cellKey: string): number {
    return this.#cellCounts.get(cellKey) ?? 0;
  }

  list(): WorldMarkingRecord[] {
    return Array.from(this.#records.values());
  }

  #bumpCell(cellKey: string, delta: number): void {
    const next = (this.#cellCounts.get(cellKey) ?? 0) + delta;
    if (next <= 0) this.#cellCounts.delete(cellKey);
    else this.#cellCounts.set(cellKey, next);
  }

  applyStamp(
    pos: RingPos,
    normal: Vec3,
    tangent: Vec3,
    radiusM: number,
    stampId: MarkingStampId,
    pigment: MarkingPigmentId,
    sheltered: boolean,
    simTimeS: number,
    circumferenceM: number,
    author = MARKING_AUTHOR_LOCAL,
    explicitId?: string,
  ): { marking: WorldMarkingRecord; op: WorldMarkingOp } {
    const frame = validateOrthonormalFrame(normal, tangent);
    if (!frame) throw new RangeError('world-markings: non-orthonormal surface frame');
    const safeSimS = Number.isFinite(simTimeS) ? simTimeS : 0;
    const seq = this.#nextSeq++;
    const id = typeof explicitId === 'string' && explicitId.length > 0 ? explicitId : `m-${seq}`;
    const normPos = normalisePos(pos, circumferenceM);
    const cellKey = markingCellKey(normPos, circumferenceM);
    const prevCell = this.#recordCells.get(id);
    if (prevCell !== undefined) this.#bumpCell(prevCell, -1);
    const safeRadius = Number.isFinite(radiusM)
      ? Math.min(MARKING_MAX_RADIUS_M, Math.max(MARKING_MIN_RADIUS_M, radiusM))
      : MARKING_DEFAULT_RADIUS_M;
    const marking: WorldMarkingRecord = {
      id,
      pos: normPos,
      normal: frame.normal,
      tangent: frame.tangent,
      radiusM: safeRadius,
      stampId,
      pigment,
      sheltered: Boolean(sheltered),
      author,
      createdSimS: safeSimS,
      seq,
    };
    const op: WorldMarkingOp = {
      kind: 'stamp',
      seq,
      author,
      simTimeS: safeSimS,
      id,
      pos: normPos,
      normal: frame.normal,
      tangent: frame.tangent,
      radiusM: safeRadius,
      stampId,
      pigment,
      sheltered: marking.sheltered,
    };
    this.#records.set(id, marking);
    this.#recordCells.set(id, cellKey);
    this.#bumpCell(cellKey, 1);
    this.#ops.push(op);
    if (this.#ops.length > MARKING_MAX_OP_HISTORY) {
      this.#ops.splice(0, this.#ops.length - MARKING_MAX_OP_HISTORY);
    }
    return { marking, op };
  }

  applyErase(id: string, simTimeS: number, author = MARKING_AUTHOR_LOCAL): WorldMarkingOp | null {
    if (!this.#records.has(id)) return null;
    const safeSimS = Number.isFinite(simTimeS) ? simTimeS : 0;
    const seq = this.#nextSeq++;
    const prevCell = this.#recordCells.get(id);
    if (prevCell !== undefined) this.#bumpCell(prevCell, -1);
    this.#recordCells.delete(id);
    this.#records.delete(id);
    const op: WorldMarkingOp = { kind: 'erase', seq, author, simTimeS: safeSimS, id };
    this.#ops.push(op);
    if (this.#ops.length > MARKING_MAX_OP_HISTORY) {
      this.#ops.splice(0, this.#ops.length - MARKING_MAX_OP_HISTORY);
    }
    return op;
  }

  queryNearby(
    spec: Pick<RingSpec, 'circumferenceM'>,
    origin: RingPos,
    maxDistM = 160,
    maxCount = 64,
    simTimeS = 0,
  ): readonly VisibleWorldMarking[] {
    if (
      this.#records.size === 0 ||
      !isFinitePos(origin) ||
      !(spec.circumferenceM > 0) ||
      !(maxDistM > 0) ||
      maxCount <= 0
    ) {
      return [];
    }
    const found: VisibleWorldMarking[] = [];
    for (const record of this.#records.values()) {
      const distM = distance3M(origin, record.pos, spec.circumferenceM);
      if (Number.isFinite(distM) && distM <= maxDistM) {
        found.push({ record, distM, weathering: computeWeathering(record, simTimeS) });
      }
    }
    found.sort(
      (a, b) =>
        a.distM - b.distM || (a.record.id < b.record.id ? -1 : a.record.id > b.record.id ? 1 : 0),
    );
    return found.length > maxCount ? found.slice(0, maxCount) : found;
  }

  exportSnapshot(): WorldMarkingSnapshot {
    return {
      version: MARKING_SNAPSHOT_VERSION,
      ringKey: this.ringKey,
      nextSeq: this.#nextSeq,
      markings: this.list().map((r) => ({
        ...r,
        pos: { ...r.pos },
        normal: [r.normal[0], r.normal[1], r.normal[2]],
        tangent: [r.tangent[0], r.tangent[1], r.tangent[2]],
      })),
      ops: this.#ops.map((o) =>
        o.kind === 'stamp'
          ? {
              ...o,
              pos: { ...o.pos },
              normal: [o.normal[0], o.normal[1], o.normal[2]],
              tangent: [o.tangent[0], o.tangent[1], o.tangent[2]],
            }
          : { ...o },
      ),
    };
  }

  importSnapshot(raw: unknown, circumferenceM: number, halfWidthM?: number): boolean {
    if (!raw || typeof raw !== 'object') return false;
    if (!(circumferenceM > 0) || !Number.isFinite(circumferenceM)) return false;
    const snap = raw as Partial<WorldMarkingSnapshot>;
    if (snap.version !== MARKING_SNAPSHOT_VERSION || snap.ringKey !== this.ringKey) return false;
    if (typeof snap.nextSeq !== 'number' || !Number.isSafeInteger(snap.nextSeq) || snap.nextSeq < 1)
      return false;
    if (!Array.isArray(snap.markings) || !Array.isArray(snap.ops)) return false;
    if (snap.markings.length > MAX_MARKINGS_PER_RING || snap.ops.length > MARKING_MAX_OP_HISTORY)
      return false;

    const nextRecords = new Map<string, WorldMarkingRecord>();
    const nextRecordCells = new Map<string, string>();
    const nextCellCounts = new Map<string, number>();
    let maxSeq = 0;

    for (const item of snap.markings as Partial<WorldMarkingRecord>[]) {
      if (!item || typeof item !== 'object') return false;
      if (typeof item.id !== 'string' || item.id.length === 0 || item.id.length > 64) return false;
      if (nextRecords.has(item.id) || !isFinitePos(item.pos)) return false;
      if (
        halfWidthM !== undefined &&
        Number.isFinite(halfWidthM) &&
        Math.abs(item.pos.u) > halfWidthM
      )
        return false;
      const frame = validateOrthonormalFrame(item.normal, item.tangent);
      if (!frame) return false;
      if (
        typeof item.radiusM !== 'number' ||
        !Number.isFinite(item.radiusM) ||
        item.radiusM < MARKING_MIN_RADIUS_M ||
        item.radiusM > MARKING_MAX_RADIUS_M
      )
        return false;
      if (!isValidStampId(item.stampId) || !isValidPigmentId(item.pigment)) return false;
      if (typeof item.sheltered !== 'boolean') return false;
      if (
        typeof item.author !== 'string' ||
        item.author.trim().length === 0 ||
        item.author.length > 64
      )
        return false;
      if (typeof item.createdSimS !== 'number' || !Number.isFinite(item.createdSimS)) return false;
      if (typeof item.seq !== 'number' || !Number.isSafeInteger(item.seq) || item.seq < 1)
        return false;
      if (item.seq > maxSeq) maxSeq = item.seq;

      const normPos = normalisePos(item.pos, circumferenceM);
      const cellKey = markingCellKey(normPos, circumferenceM);
      const cellNext = (nextCellCounts.get(cellKey) ?? 0) + 1;
      if (cellNext > MAX_MARKINGS_PER_CELL) return false;
      nextCellCounts.set(cellKey, cellNext);
      nextRecordCells.set(item.id, cellKey);
      nextRecords.set(item.id, {
        id: item.id,
        pos: normPos,
        normal: frame.normal,
        tangent: frame.tangent,
        radiusM: item.radiusM,
        stampId: item.stampId,
        pigment: item.pigment,
        sheltered: item.sheltered,
        author: item.author.trim(),
        createdSimS: item.createdSimS,
        seq: item.seq,
      });
    }

    const nextOps: WorldMarkingOp[] = [];
    for (const op of snap.ops as Partial<WorldMarkingOp>[]) {
      if (!op || typeof op !== 'object') return false;
      if (typeof op.seq !== 'number' || !Number.isSafeInteger(op.seq) || op.seq < 1) return false;
      if (typeof op.author !== 'string' || op.author.trim().length === 0 || op.author.length > 64)
        return false;
      if (typeof op.simTimeS !== 'number' || !Number.isFinite(op.simTimeS)) return false;
      if (typeof op.id !== 'string' || op.id.length === 0 || op.id.length > 64) return false;
      if (op.seq > maxSeq) maxSeq = op.seq;
      if (op.kind === 'stamp') {
        if (!isFinitePos(op.pos)) return false;
        const frame = validateOrthonormalFrame(op.normal, op.tangent);
        if (!frame) return false;
        if (
          typeof op.radiusM !== 'number' ||
          !Number.isFinite(op.radiusM) ||
          op.radiusM < MARKING_MIN_RADIUS_M ||
          op.radiusM > MARKING_MAX_RADIUS_M
        )
          return false;
        if (!isValidStampId(op.stampId) || !isValidPigmentId(op.pigment)) return false;
        if (typeof op.sheltered !== 'boolean') return false;
        nextOps.push({
          kind: 'stamp',
          seq: op.seq,
          author: op.author.trim(),
          simTimeS: op.simTimeS,
          id: op.id,
          pos: normalisePos(op.pos, circumferenceM),
          normal: frame.normal,
          tangent: frame.tangent,
          radiusM: op.radiusM,
          stampId: op.stampId,
          pigment: op.pigment,
          sheltered: op.sheltered,
        });
      } else if (op.kind === 'erase') {
        nextOps.push({
          kind: 'erase',
          seq: op.seq,
          author: op.author.trim(),
          simTimeS: op.simTimeS,
          id: op.id,
        });
      } else {
        return false;
      }
    }

    this.#records = nextRecords;
    this.#recordCells = nextRecordCells;
    this.#cellCounts = nextCellCounts;
    this.#ops = nextOps;
    this.#nextSeq = Math.max(snap.nextSeq, maxSeq + 1);
    return true;
  }
}

const sampleScratch: VolumeSample = { densityM: 0, material: 0 };

function evalDensity(
  ctx: RingContext,
  store: VolumeStore | null,
  pos: RingPos,
  ds: number,
  du: number,
  dh: number,
): number {
  if (store && store.editedChunkCount > 0) {
    return sampleVolumeInto(ctx, store, pos.ts0, pos.s + ds, pos.u + du, pos.h + dh, sampleScratch)
      .densityM;
  }
  return baseDensityAt(ctx, pos.ts0, pos.s + ds, pos.u + du, pos.h + dh);
}

function normalizeVec3(x: number, y: number, z: number, fallback: Vec3): Vec3 {
  const len = Math.sqrt(x * x + y * y + z * z);
  if (!Number.isFinite(len) || len <= 1e-12) return fallback;
  return [x / len, y / len, z / len];
}

export function sampleMarkingSurface(
  ctx: RingContext,
  store: VolumeStore | null,
  view: { readonly pos: RingPos; readonly yaw: number; readonly pitch: number },
  maxReachM = MAX_MARKING_REACH_M,
  rollRad = 0,
): MarkingSurfaceSample {
  const miss = (rejectedWater = false): MarkingSurfaceSample => ({
    hit: false,
    pos: { ts0: 0, s: 0, u: 0, h: 0 },
    normal: [0, 0, 1],
    tangent: [1, 0, 0],
    distM: 0,
    material: 0,
    sheltered: false,
    rejectedWater,
  });
  if (
    !isFinitePos(view.pos) ||
    !Number.isFinite(view.yaw) ||
    !Number.isFinite(view.pitch) ||
    !(maxReachM > 0)
  ) {
    return miss(false);
  }
  const rayHit = digRaycastView(ctx, store, view, Math.min(maxReachM, MAX_MARKING_REACH_M));
  if (!rayHit.hit) return miss(false);
  if (rayHit.material === ctx.materialIds.water) return miss(true);
  const hitPos = normalisePos(rayHit.pos, ctx.spec.circumferenceM);
  const rayDir = viewDirection(view.yaw, view.pitch);
  const backFallback = normalizeVec3(-rayDir[0], -rayDir[1], -rayDir[2], [0, 0, 1]);
  const eps = 0.15;
  const gx =
    evalDensity(ctx, store, hitPos, eps, 0, 0) - evalDensity(ctx, store, hitPos, -eps, 0, 0);
  const gy =
    evalDensity(ctx, store, hitPos, 0, eps, 0) - evalDensity(ctx, store, hitPos, 0, -eps, 0);
  const gz =
    evalDensity(ctx, store, hitPos, 0, 0, eps) - evalDensity(ctx, store, hitPos, 0, 0, -eps);
  let normal = normalizeVec3(-gx, -gy, -gz, backFallback);
  if (normal[0] * rayDir[0] + normal[1] * rayDir[1] + normal[2] * rayDir[2] > 0) {
    normal = [-normal[0], -normal[1], -normal[2]];
  }
  const refX = -Math.sin(view.yaw);
  const refY = Math.cos(view.yaw);
  const dot = refX * normal[0] + refY * normal[1];
  let tx = refX - dot * normal[0];
  let ty = refY - dot * normal[1];
  let tz = -dot * normal[2];
  if (tx * tx + ty * ty + tz * tz <= 1e-8) {
    const fx = Math.abs(normal[0]) < 0.9 ? 1 : 0;
    const fy = Math.abs(normal[0]) < 0.9 ? 0 : 1;
    const fDot = fx * normal[0] + fy * normal[1];
    tx = fx - fDot * normal[0];
    ty = fy - fDot * normal[1];
    tz = -fDot * normal[2];
  }
  const baseT = normalizeVec3(tx, ty, tz, [1, 0, 0]);
  const safeRoll = Number.isFinite(rollRad) ? rollRad : 0;
  let tangent = baseT;
  if (Math.abs(safeRoll) > 1e-9) {
    const bx = normal[1] * baseT[2] - normal[2] * baseT[1];
    const by = normal[2] * baseT[0] - normal[0] * baseT[2];
    const bz = normal[0] * baseT[1] - normal[1] * baseT[0];
    const c = Math.cos(safeRoll);
    const s = Math.sin(safeRoll);
    tangent = normalizeVec3(
      baseT[0] * c + bx * s,
      baseT[1] * c + by * s,
      baseT[2] * c + bz * s,
      baseT,
    );
  }
  let sheltered = normal[2] < -0.35;
  if (!sheltered) {
    const probeBase: RingPos = {
      ts0: hitPos.ts0,
      s: hitPos.s + normal[0] * 0.25,
      u: hitPos.u + normal[1] * 0.25,
      h: hitPos.h + normal[2] * 0.25,
    };
    for (const dh of [2, 4, 8, 12, 18, 24]) {
      if (evalDensity(ctx, store, probeBase, 0, 0, dh) >= 0) {
        sheltered = true;
        break;
      }
    }
  }
  return {
    hit: true,
    pos: hitPos,
    normal,
    tangent,
    distM: rayHit.distM,
    material: rayHit.material,
    sheltered,
    rejectedWater: false,
  };
}
