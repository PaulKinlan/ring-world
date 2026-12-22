// Snap-grid modular building validation, structural log, enclosed-shelter detection,
// and zero-allocation SoA sync (`packages/sim/src/building/log.ts`, #1370).
import { deltaPosS, type Ground, type RingPos, type RingSpec } from '@arcward/core';
import { RIM_MARGIN_M } from '../craft/tuning.ts';
import {
  getBuildingPartSpec,
  isValidBuildingMaterial,
  isValidBuildingPartKind,
} from './catalog.ts';
import {
  applyOpToParts,
  approxTerrainSlopeRad,
  clampBuildingScale,
  cloneBuildingOp,
  clonePartRecord,
  evaluateEnclosedShelterInto,
  isPosFinite,
  normalizeAuthorString,
  safeGroundHeightAt,
  sanitizeBuildingAuthor,
  sanitizeBuildingAuthorKind,
  serializePartRecord,
  snapBuildingGridPos,
  wrapRad,
} from './log-shared.ts';
import { buildBuildingSnapshot, validateBuildingSnapshotImport } from './log-snapshot.ts';
import { isBuildingSiteOnOptionBWindow } from './option-b.ts';
import {
  BUILDING_AUTHOR_LOCAL,
  BUILDING_DEFAULT_MAX_OPS,
  BUILDING_GRID_M,
  BUILDING_MAX_PARTS,
  BUILDING_MAX_SLOPE_RAD,
  BUILDING_STEP_H_M,
  type BuildingOp,
  type BuildingPartInstanceBuffer,
  type BuildingPartRecord,
  type BuildingPlaceOutcome,
  type BuildingPlaceRequest,
  type BuildingRemoveOptions,
  type BuildingRollbackResult,
  type BuildingShelterEvaluation,
  type BuildingSnapshot,
  MAX_BUILDING_PLACE_REACH_M,
} from './types.ts';

export {
  createBuildingInstanceBuffer,
  evaluateEnclosedShelterInto,
  sanitizeBuildingAuthor,
  sanitizeBuildingAuthorKind,
  snapBuildingGridPos,
  tilesForCircumference,
} from './log-shared.ts';
export { replayBuildingOps } from './log-snapshot.ts';

function occupied(
  parts: readonly BuildingPartRecord[],
  pos: RingPos,
  circumferenceM: number,
): boolean {
  // Reject other layers and rows before computing the wrapped ring distance.
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (
      part &&
      Math.abs(part.pos.h - pos.h) < 0.75 &&
      Math.abs(part.pos.u - pos.u) < 0.75 &&
      Math.abs(deltaPosS(part.pos, pos, circumferenceM)) < 0.75
    ) {
      return true;
    }
  }
  return false;
}

export class RingBuildingLog {
  readonly parts: BuildingPartRecord[] = [];
  readonly #ops: BuildingOp[] = [];
  readonly #baselineParts: BuildingPartRecord[] = [];
  nextId = 1;
  nextSeq = 1;
  maxParts = BUILDING_MAX_PARTS;
  maxOps = BUILDING_DEFAULT_MAX_OPS;
  dirty = true;
  #lastBuffer: BuildingPartInstanceBuffer | null = null;
  #lastBufferTick = -1;

  get ops(): readonly BuildingOp[] {
    return this.#ops.map(cloneBuildingOp);
  }

  opsByAuthor(author: string): readonly BuildingOp[] {
    const target = normalizeAuthorString(author);
    if (!target) return [];
    const out: BuildingOp[] = [];
    for (let i = 0; i < this.#ops.length; i++) {
      const op = this.#ops[i];
      if (op && op.author === target) out.push(cloneBuildingOp(op));
    }
    return out;
  }

  partsByAuthor(author: string): readonly BuildingPartRecord[] {
    const target = normalizeAuthorString(author);
    if (!target) return [];
    const out: BuildingPartRecord[] = [];
    for (let i = 0; i < this.parts.length; i++) {
      const part = this.parts[i];
      if (part && (part.author ?? BUILDING_AUTHOR_LOCAL) === target) {
        out.push(part);
      }
    }
    return out;
  }

  #resolvedMaxParts(): number {
    return Number.isFinite(this.maxParts) && this.maxParts > 0
      ? Math.trunc(this.maxParts)
      : BUILDING_MAX_PARTS;
  }

  #resolvedMaxOps(): number {
    return Number.isFinite(this.maxOps) && this.maxOps >= 1
      ? Math.trunc(this.maxOps)
      : BUILDING_DEFAULT_MAX_OPS;
  }

  #pushOp(op: BuildingOp): void {
    this.#ops.push(op);
    const cap = this.#resolvedMaxOps();
    const maxParts = this.#resolvedMaxParts();
    while (this.#ops.length > cap) {
      const evicted = this.#ops.shift();
      if (evicted) applyOpToParts(this.#baselineParts, evicted, maxParts);
    }
  }

  place(
    req: BuildingPlaceRequest,
    ring: RingSpec,
    playerPos: Readonly<RingPos>,
    ground: Ground | null,
    currentTick: number,
  ): BuildingPlaceOutcome {
    if (
      !req ||
      typeof req !== 'object' ||
      !isValidBuildingPartKind(req.kind) ||
      !isValidBuildingMaterial(req.kind, req.mat)
    ) {
      return { placed: false, reason: 'invalid-part' };
    }
    if (!isPosFinite(req.pos) || !isPosFinite(playerPos)) {
      return { placed: false, reason: 'invalid-pos' };
    }
    if (
      !Number.isFinite(this.maxParts) ||
      this.maxParts <= 0 ||
      this.parts.length >= this.maxParts
    ) {
      return { placed: false, reason: 'capacity-full' };
    }

    const C = ring?.circumferenceM;
    if (
      !ring ||
      typeof ring !== 'object' ||
      !Number.isFinite(C) ||
      C <= 0 ||
      !Number.isFinite(ring.widthM) ||
      ring.widthM <= 0 ||
      !Number.isFinite(ring.radiusM) ||
      ring.radiusM <= 0
    ) {
      return { placed: false, reason: 'out-of-bounds' };
    }
    const snapped = snapBuildingGridPos(req.pos, C);
    if (!isPosFinite(snapped)) {
      return { placed: false, reason: 'invalid-pos' };
    }
    const maxU = Math.max(0, ring.widthM * 0.5 - RIM_MARGIN_M);
    if (Math.abs(snapped.u) > maxU) {
      return { placed: false, reason: 'out-of-bounds' };
    }
    if (isBuildingSiteOnOptionBWindow(ring, snapped)) {
      return { placed: false, reason: 'out-of-bounds' };
    }

    const reachDs = deltaPosS(playerPos, snapped, C);
    const reachDu = snapped.u - playerPos.u;
    const reachDh = snapped.h - playerPos.h;
    const reachM = Math.hypot(reachDs, reachDu, reachDh);
    if (!Number.isFinite(reachM) || reachM > MAX_BUILDING_PLACE_REACH_M) {
      return { placed: false, reason: 'out-of-reach' };
    }

    if (occupied(this.parts, snapped, C)) return { placed: false, reason: 'occupied' };

    // Structural support & slope validation.
    const finiteGround = ground ? safeGroundHeightAt(ground, snapped.ts0, snapped.s, snapped.u) : 0;
    const onGround = Math.abs(snapped.h - finiteGround) <= 1.25;
    if (onGround && ground) {
      const slope = approxTerrainSlopeRad(ground, snapped, C);
      if (slope > BUILDING_MAX_SLOPE_RAD) {
        return { placed: false, reason: 'steep-slope' };
      }
    }

    let hasPartSupport = false;
    if (!onGround) {
      const radius = BUILDING_GRID_M * 1.45;
      // Support is existential; recent neighbours usually belong to the current layer.
      for (let i = this.parts.length - 1; i >= 0; i--) {
        const ex = this.parts[i];
        if (!ex) continue;
        const dh = snapped.h - ex.pos.h;
        if (!(dh >= 0 && dh <= BUILDING_STEP_H_M + 0.6)) continue;
        const du = Math.abs(ex.pos.u - snapped.u);
        if (du > radius) continue;
        const ds = Math.abs(deltaPosS(ex.pos, snapped, C));
        if (Math.hypot(ds, du) <= radius) {
          hasPartSupport = true;
          break;
        }
      }
    }
    if (!onGround && !hasPartSupport) {
      return { placed: false, reason: 'unsupported' };
    }

    const spec = getBuildingPartSpec(req.kind);
    const yawRad =
      req.yawRad !== undefined && Number.isFinite(req.yawRad) ? wrapRad(req.yawRad) : 0;
    const scaleX = clampBuildingScale(req.scaleX);
    const scaleY = clampBuildingScale(req.scaleY);
    const scaleZ = clampBuildingScale(req.scaleZ);
    if (
      !Number.isSafeInteger(this.nextId) ||
      this.nextId < 1 ||
      this.nextId >= Number.MAX_SAFE_INTEGER
    ) {
      throw new RangeError('sim/building: part id space exhausted');
    }
    if (
      !Number.isSafeInteger(this.nextSeq) ||
      this.nextSeq < 1 ||
      this.nextSeq >= Number.MAX_SAFE_INTEGER
    ) {
      throw new RangeError('sim/building: op sequence space exhausted');
    }
    const seed =
      req.seed !== undefined && Number.isFinite(req.seed)
        ? req.seed >>> 0
        : (this.nextId * 2654435761) >>> 0;
    const safeCreatedTick = Number.isFinite(currentTick) ? Math.max(0, Math.trunc(currentTick)) : 0;
    const author = sanitizeBuildingAuthor(req.author);
    const authorKind = sanitizeBuildingAuthorKind(req.authorKind);
    const seq = this.nextSeq++;

    const record: BuildingPartRecord = {
      id: this.nextId++,
      kind: req.kind,
      ...(req.mat !== undefined ? { mat: req.mat } : null),
      kindId: spec.kindId,
      pos: snapped,
      yawRad,
      scaleX,
      scaleY,
      scaleZ,
      enclosed: false,
      patina: 0,
      seed,
      createdTick: safeCreatedTick,
      author,
      authorKind,
      seq,
    };
    this.parts.push(record);
    this.#pushOp({
      kind: 'place',
      seq,
      tick: safeCreatedTick,
      author,
      authorKind,
      part: serializePartRecord(record),
    });
    this.dirty = true;
    return { placed: true, reason: 'ok', part: record };
  }

  clear(): void {
    this.parts.length = 0;
    this.#ops.length = 0;
    this.#baselineParts.length = 0;
    this.nextId = 1;
    this.nextSeq = 1;
    this.dirty = true;
  }

  remove(partId: number, opts?: BuildingRemoveOptions): boolean {
    if (!Number.isSafeInteger(partId) || partId < 1) return false;
    for (let i = 0; i < this.parts.length; i++) {
      if (this.parts[i]?.id === partId) {
        if (
          !Number.isSafeInteger(this.nextSeq) ||
          this.nextSeq < 1 ||
          this.nextSeq >= Number.MAX_SAFE_INTEGER
        ) {
          throw new RangeError('sim/building: op sequence space exhausted');
        }
        this.parts.splice(i, 1);
        const author = sanitizeBuildingAuthor(opts?.author);
        const authorKind = sanitizeBuildingAuthorKind(opts?.authorKind);
        const tick =
          opts?.tick !== undefined && Number.isFinite(opts.tick)
            ? Math.max(0, Math.trunc(opts.tick))
            : 0;
        this.#pushOp({
          kind: 'remove',
          seq: this.nextSeq++,
          tick,
          author,
          authorKind,
          partId,
        });
        this.dirty = true;
        return true;
      }
    }
    return false;
  }

  /**
   * Removes every building op and part attributed to `author` (both active op-log entries and
   * compacted/legacy baseline parts), then deterministically replays surviving ops so any parts
   * from other authors that `author` had removed are restored (design 22 moderator rollback).
   */
  rollbackByAuthor(author: string): BuildingRollbackResult {
    const target = normalizeAuthorString(author);
    if (!target) {
      return { author: '', removedOps: 0, removedParts: 0, restoredParts: 0 };
    }

    const prevIds = new Set<number>();
    for (let i = 0; i < this.parts.length; i++) {
      const p = this.parts[i];
      if (p) prevIds.add(p.id);
    }

    let baselineRemoved = 0;
    for (let i = this.#baselineParts.length - 1; i >= 0; i--) {
      const p = this.#baselineParts[i];
      if (p && (p.author ?? BUILDING_AUTHOR_LOCAL) === target) {
        this.#baselineParts.splice(i, 1);
        baselineRemoved++;
      }
    }

    let removedOps = 0;
    const survivingOps: BuildingOp[] = [];
    for (let i = 0; i < this.#ops.length; i++) {
      const op = this.#ops[i];
      if (!op) continue;
      if (op.author === target) {
        removedOps++;
      } else {
        survivingOps.push(op);
      }
    }
    this.#ops.length = 0;
    for (let i = 0; i < survivingOps.length; i++) {
      this.#ops.push(survivingOps[i] as BuildingOp);
    }

    if (removedOps === 0 && baselineRemoved === 0) {
      return { author: target, removedOps: 0, removedParts: 0, restoredParts: 0 };
    }

    const maxParts = this.#resolvedMaxParts();
    const rebuilt: BuildingPartRecord[] = [];
    for (let i = 0; i < this.#baselineParts.length && rebuilt.length < maxParts; i++) {
      rebuilt.push(clonePartRecord(this.#baselineParts[i] as BuildingPartRecord));
    }
    for (let i = 0; i < this.#ops.length; i++) {
      applyOpToParts(rebuilt, this.#ops[i] as BuildingOp, maxParts);
    }

    const nextIds = new Set<number>();
    for (let i = 0; i < rebuilt.length; i++) {
      const p = rebuilt[i];
      if (p) nextIds.add(p.id);
    }

    let removedParts = 0;
    for (const id of prevIds) {
      if (!nextIds.has(id)) removedParts++;
    }
    let restoredParts = 0;
    for (const id of nextIds) {
      if (!prevIds.has(id)) restoredParts++;
    }

    this.parts.length = 0;
    for (let i = 0; i < rebuilt.length; i++) {
      this.parts.push(rebuilt[i] as BuildingPartRecord);
    }
    this.dirty = true;
    return { author: target, removedOps, removedParts, restoredParts };
  }

  syncToBuffer(
    buf: BuildingPartInstanceBuffer,
    currentTick: number,
    circumferenceM: number,
    shelterOut: BuildingShelterEvaluation,
    appendedToCleanLog = false,
  ): void {
    const n = Math.min(this.parts.length, buf.capacity);
    const safeTick = Number.isFinite(currentTick) ? currentTick : 0;
    // A same-tick append leaves transforms and age unchanged. Enclosure can
    // still change for every earlier part, so always evaluate it below.
    const appendOnly =
      appendedToCleanLog &&
      this.#lastBuffer === buf &&
      this.#lastBufferTick === safeTick &&
      buf.count + 1 === n;
    buf.count = n;
    for (let i = appendOnly ? n - 1 : 0; i < n; i++) {
      const p = this.parts[i];
      if (!p) continue;
      buf.ts0[i] = p.pos.ts0;
      buf.s[i] = p.pos.s;
      buf.u[i] = p.pos.u;
      buf.h[i] = p.pos.h;
      buf.yawRad[i] = p.yawRad;
      buf.partKindId[i] = p.kindId;
      if (buf.mat) buf.mat[i] = p.mat ?? 0;
      buf.scaleX[i] = p.scaleX;
      buf.scaleY[i] = p.scaleY;
      buf.scaleZ[i] = p.scaleZ;
      const created = Number.isFinite(p.createdTick) ? p.createdTick : 0;
      const ageTicks = Math.max(0, safeTick - created);
      const baseAgePatina = Math.min(1, ageTicks / 216_000);
      const offset =
        typeof p.patinaOffset === 'number' && Number.isFinite(p.patinaOffset) ? p.patinaOffset : 0;
      p.patina = Math.max(0, Math.min(1, baseAgePatina + offset));
      buf.patina[i] = p.patina;
      buf.seed[i] = p.seed;
    }
    evaluateEnclosedShelterInto(this.parts, circumferenceM, buf, shelterOut);
    this.#lastBuffer = buf;
    this.#lastBufferTick = safeTick;
    this.dirty = false;
  }

  exportSnapshot(): BuildingSnapshot {
    return buildBuildingSnapshot(this.parts, this.#ops, this.nextId, this.nextSeq);
  }

  importSnapshot(
    raw: unknown,
    circumferenceM: number,
    maxAbsUM?: number,
    ring?:
      | (Pick<RingSpec, 'circumferenceM'> & Partial<Pick<RingSpec, 'ends' | 'bands' | 'generator'>>)
      | null,
  ): boolean {
    const imported = validateBuildingSnapshotImport(
      raw,
      circumferenceM,
      maxAbsUM,
      ring,
      this.#resolvedMaxParts(),
      this.#resolvedMaxOps(),
    );
    if (!imported) return false;

    this.parts.length = 0;
    for (let i = 0; i < imported.parts.length; i++) {
      this.parts.push(imported.parts[i] as BuildingPartRecord);
    }
    this.#baselineParts.length = 0;
    for (let i = 0; i < imported.baselineParts.length; i++) {
      this.#baselineParts.push(imported.baselineParts[i] as BuildingPartRecord);
    }
    this.#ops.length = 0;
    for (let i = 0; i < imported.ops.length; i++) {
      this.#ops.push(imported.ops[i] as BuildingOp);
    }
    this.nextId = imported.nextId;
    this.nextSeq = imported.nextSeq;
    this.dirty = true;
    return true;
  }
}
