// Snap-grid modular building validation, structural log, enclosed-shelter detection,
// and zero-allocation SoA sync (`packages/sim/src/building/log.ts`, #1370).
import {
  absS,
  deltaPosS,
  floorMod,
  fromAbsS,
  type Ground,
  normalisePos,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { RIM_MARGIN_M } from '../craft/tuning.ts';
import { getBuildingPartSpec, isValidBuildingPartKind } from './catalog.ts';
import {
  BUILDING_GRID_M,
  BUILDING_MAX_PARTS,
  BUILDING_MAX_SLOPE_RAD,
  BUILDING_SHELTER_RADIUS_M,
  BUILDING_SNAPSHOT_VERSION,
  BUILDING_STEP_H_M,
  type BuildingPartInstanceBuffer,
  type BuildingPartRecord,
  type BuildingPlaceOutcome,
  type BuildingPlaceRequest,
  type BuildingSerializedPart,
  type BuildingShelterEvaluation,
  type BuildingSnapshot,
  MAX_BUILDING_PLACE_REACH_M,
} from './types.ts';

function wrapRad(rad: number): number {
  const twoPi = Math.PI * 2;
  const w = floorMod(rad + Math.PI, twoPi) - Math.PI;
  return w === -Math.PI ? Math.PI : w;
}

/** Snaps `pos` onto `BUILDING_GRID_M × BUILDING_STEP_H_M` cleanly across the `ts0 = 0` seam. */
export function snapBuildingGridPos(
  pos: Readonly<RingPos>,
  circumferenceM: number,
  out?: RingPos,
): RingPos {
  if (!isPosFinite(pos)) {
    if (out) {
      out.ts0 = 0;
      out.s = 0;
      out.u = 0;
      out.h = 0;
      return out;
    }
    return { ts0: 0, s: 0, u: 0, h: 0 };
  }
  const safeC = Number.isFinite(circumferenceM) && circumferenceM > 0 ? circumferenceM : 64;
  const norm = normalisePos({ ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h }, safeC);
  let res: RingPos;
  if (safeC >= TILE_BASE_M && TILE_BASE_M % BUILDING_GRID_M === 0 && safeC % TILE_BASE_M === 0) {
    // Tile-local snap preserves exact Float64 ts0 across arbitrary Great Ring circumferences (#1522).
    const snappedTileS = Math.round(norm.s / BUILDING_GRID_M) * BUILDING_GRID_M;
    res = normalisePos({ ts0: norm.ts0, s: snappedTileS, u: norm.u, h: norm.h }, safeC);
  } else {
    const totalS = absS(norm);
    const snappedAbsS = floorMod(Math.round(totalS / BUILDING_GRID_M) * BUILDING_GRID_M, safeC);
    res = fromAbsS(snappedAbsS, safeC);
  }
  const snappedU = Math.round(pos.u / BUILDING_GRID_M) * BUILDING_GRID_M;
  const snappedH = Math.round(pos.h / BUILDING_STEP_H_M) * BUILDING_STEP_H_M;
  if (out) {
    out.ts0 = res.ts0;
    out.s = res.s === 0 ? 0 : res.s;
    out.u = snappedU === 0 ? 0 : snappedU;
    out.h = snappedH === 0 ? 0 : snappedH;
    return out;
  }
  return {
    ts0: res.ts0,
    s: res.s === 0 ? 0 : res.s,
    u: snappedU === 0 ? 0 : snappedU,
    h: snappedH === 0 ? 0 : snappedH,
  };
}

/** Preallocates a fixed-capacity zero-copy SoA instance buffer for `render-building`. */
export function createBuildingInstanceBuffer(
  capacity = BUILDING_MAX_PARTS,
): BuildingPartInstanceBuffer {
  const cap =
    Number.isFinite(capacity) && Math.trunc(capacity) >= 1
      ? Math.trunc(capacity)
      : BUILDING_MAX_PARTS;
  return {
    capacity: cap,
    count: 0,
    ts0: new Float64Array(cap),
    s: new Float32Array(cap),
    u: new Float64Array(cap),
    h: new Float32Array(cap),
    yawRad: new Float32Array(cap),
    partKindId: new Uint8Array(cap),
    scaleX: new Float32Array(cap),
    scaleY: new Float32Array(cap),
    scaleZ: new Float32Array(cap),
    enclosed: new Uint8Array(cap),
    patina: new Float32Array(cap),
    seed: new Uint32Array(cap),
  };
}

function safeHeightAt(ground: Ground, ts0: number, s: number, u: number): number {
  try {
    const h = ground.heightAt(ts0, s, u);
    return Number.isFinite(h) ? h : Number.NaN;
  } catch {
    return Number.NaN;
  }
}

function approxTerrainSlopeRad(
  ground: Ground,
  pos: Readonly<RingPos>,
  circumferenceM: number,
): number {
  const eps = 1.0;
  const hCenter = safeHeightAt(ground, pos.ts0, pos.s, pos.u);
  if (!Number.isFinite(hCenter)) return 0;
  const pPlusS = normalisePos({ ts0: pos.ts0, s: pos.s + eps, u: pos.u, h: 0 }, circumferenceM);
  const hPlusS = safeHeightAt(ground, pPlusS.ts0, pPlusS.s, pPlusS.u);
  const hPlusU = safeHeightAt(ground, pos.ts0, pos.s, pos.u + eps);
  const dS = Number.isFinite(hPlusS) ? (hPlusS - hCenter) / eps : 0;
  const dU = Number.isFinite(hPlusU) ? (hPlusU - hCenter) / eps : 0;
  return Math.atan(Math.hypot(dS, dU));
}

function isPosFinite(pos: Readonly<RingPos> | null | undefined): pos is RingPos {
  return (
    !!pos &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

function isValidPartId(id: unknown): id is number {
  return (
    typeof id === 'number' && Number.isSafeInteger(id) && id >= 1 && id < Number.MAX_SAFE_INTEGER
  );
}

function countBits4(mask: number): number {
  let c = 0;
  if ((mask & 1) !== 0) c++;
  if ((mask & 2) !== 0) c++;
  if ((mask & 4) !== 0) c++;
  if ((mask & 8) !== 0) c++;
  return c;
}

/**
 * Evaluates enclosed-shelter status zero-allocation from placed parts and populates
 * `buf.enclosed` per instance (`1` inside an enclosed beacon/roof+3-wall shelter).
 */
export function evaluateEnclosedShelterInto(
  parts: readonly BuildingPartRecord[],
  circumferenceM: number,
  buf: BuildingPartInstanceBuffer | null,
  out: BuildingShelterEvaluation,
): BuildingShelterEvaluation {
  const safeParts = Array.isArray(parts) ? parts : [];
  const count = safeParts.length;
  for (let i = 0; i < count; i++) {
    const p = safeParts[i];
    if (p) p.enclosed = false;
    if (buf && i < buf.capacity) buf.enclosed[i] = 0;
  }
  if (!out) {
    return {
      sheltered: false,
      shelterCenter: null,
      radiusM: BUILDING_SHELTER_RADIUS_M,
      wallCount: 0,
      roofCount: 0,
    };
  }
  out.sheltered = false;
  out.shelterCenter = null;
  out.radiusM = BUILDING_SHELTER_RADIUS_M;
  out.wallCount = 0;
  out.roofCount = 0;
  if (count === 0 || !Number.isFinite(circumferenceM) || circumferenceM <= 0) return out;

  const rMax = BUILDING_SHELTER_RADIUS_M;

  // Evaluate all shelter-beacon anchors first, then roof-slate anchors, so an open beacon
  // elsewhere on the ring never masks a fully enclosed shelter (#1522).
  let bestWalls = 0;
  let bestRoofs = 0;
  let winningAnchor: BuildingPartRecord | null = null;

  for (let pass = 0; pass < 2 && !winningAnchor; pass++) {
    const targetKind = pass === 0 ? 'shelter-beacon' : 'roof-slate';
    for (let a = 0; a < count; a++) {
      const anchor = safeParts[a];
      if (!anchor || anchor.kind !== targetKind) continue;

      let wallCount = 0;
      let roofCount = 0;
      let quadrantMask = 0;
      for (let i = 0; i < count; i++) {
        const p = safeParts[i];
        if (!p) continue;
        const ds = deltaPosS(anchor.pos, p.pos, circumferenceM);
        const du = p.pos.u - anchor.pos.u;
        const dh = p.pos.h - anchor.pos.h;
        if (
          !Number.isFinite(ds) ||
          !Number.isFinite(du) ||
          !Number.isFinite(dh) ||
          Math.hypot(ds, du) > rMax ||
          Math.abs(dh) > 6.5
        ) {
          continue;
        }

        const spec = getBuildingPartSpec(p.kind);
        if (spec.roofCover) {
          roofCount++;
        } else if (spec.wallSupport) {
          wallCount++;
          if (Math.abs(ds) >= Math.abs(du)) {
            quadrantMask |= ds >= 0 ? 1 : 2;
          } else {
            quadrantMask |= du >= 0 ? 4 : 8;
          }
        }
      }

      if (wallCount >= 3 && countBits4(quadrantMask) >= 3 && roofCount >= 1) {
        winningAnchor = anchor;
        out.wallCount = wallCount;
        out.roofCount = roofCount;
        break;
      }
      if (wallCount + roofCount > bestWalls + bestRoofs) {
        bestWalls = wallCount;
        bestRoofs = roofCount;
      }
    }
  }

  if (!winningAnchor) {
    out.wallCount = bestWalls;
    out.roofCount = bestRoofs;
    return out;
  }

  out.sheltered = true;
  out.shelterCenter = {
    ts0: winningAnchor.pos.ts0,
    s: winningAnchor.pos.s,
    u: winningAnchor.pos.u,
    h: winningAnchor.pos.h,
  };
  for (let i = 0; i < count; i++) {
    const p = safeParts[i];
    if (!p) continue;
    const ds = deltaPosS(winningAnchor.pos, p.pos, circumferenceM);
    const du = p.pos.u - winningAnchor.pos.u;
    const dh = p.pos.h - winningAnchor.pos.h;
    const inside =
      Number.isFinite(ds) &&
      Number.isFinite(du) &&
      Number.isFinite(dh) &&
      Math.hypot(ds, du) <= rMax &&
      Math.abs(dh) <= 6.5;
    p.enclosed = inside;
    if (buf && i < buf.capacity) buf.enclosed[i] = inside ? 1 : 0;
  }
  return out;
}

export class RingBuildingLog {
  readonly parts: BuildingPartRecord[] = [];
  nextId = 1;
  maxParts = BUILDING_MAX_PARTS;
  dirty = true;

  place(
    req: BuildingPlaceRequest,
    ring: RingSpec,
    playerPos: Readonly<RingPos>,
    ground: Ground | null,
    currentTick: number,
  ): BuildingPlaceOutcome {
    if (!req || !isValidBuildingPartKind(req.kind)) {
      return { placed: false, reason: 'invalid-part' };
    }
    if (!isPosFinite(req.pos) || !isPosFinite(playerPos)) {
      return { placed: false, reason: 'invalid-pos' };
    }
    if (this.parts.length >= this.maxParts) {
      return { placed: false, reason: 'capacity-full' };
    }
    if (!ring) {
      return { placed: false, reason: 'out-of-bounds' };
    }

    const C = ring.circumferenceM;
    if (!Number.isFinite(C) || C <= 0 || !Number.isFinite(ring.widthM) || ring.widthM <= 0) {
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

    const reachDs = deltaPosS(playerPos, snapped, C);
    const reachDu = snapped.u - playerPos.u;
    const reachDh = snapped.h - playerPos.h;
    const reachM = Math.hypot(reachDs, reachDu, reachDh);
    if (!Number.isFinite(reachM) || reachM > MAX_BUILDING_PLACE_REACH_M) {
      return { placed: false, reason: 'out-of-reach' };
    }

    // Collision / duplicate cell guard.
    for (let i = 0; i < this.parts.length; i++) {
      const ex = this.parts[i];
      if (!ex) continue;
      const ds = Math.abs(deltaPosS(ex.pos, snapped, C));
      const du = Math.abs(ex.pos.u - snapped.u);
      const dh = Math.abs(ex.pos.h - snapped.h);
      if (ds < 0.75 && du < 0.75 && dh < 0.75) {
        return { placed: false, reason: 'occupied' };
      }
    }

    // Structural support & slope validation.
    const groundH = ground ? safeHeightAt(ground, snapped.ts0, snapped.s, snapped.u) : 0;
    const finiteGround = Number.isFinite(groundH) ? groundH : 0;
    const onGround = Math.abs(snapped.h - finiteGround) <= 1.25;
    if (onGround && ground) {
      const slope = approxTerrainSlopeRad(ground, snapped, C);
      if (slope > BUILDING_MAX_SLOPE_RAD) {
        return { placed: false, reason: 'steep-slope' };
      }
    }

    let hasPartSupport = false;
    if (!onGround) {
      for (let i = 0; i < this.parts.length; i++) {
        const ex = this.parts[i];
        if (!ex) continue;
        const ds = Math.abs(deltaPosS(ex.pos, snapped, C));
        const du = Math.abs(ex.pos.u - snapped.u);
        const dh = snapped.h - ex.pos.h;
        if (
          Math.hypot(ds, du) <= BUILDING_GRID_M * 1.45 &&
          dh >= 0 &&
          dh <= BUILDING_STEP_H_M + 0.6
        ) {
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
    const scaleX =
      req.scaleX !== undefined && Number.isFinite(req.scaleX) && req.scaleX > 0
        ? Math.min(4, Math.max(0.25, req.scaleX))
        : 1;
    const scaleY =
      req.scaleY !== undefined && Number.isFinite(req.scaleY) && req.scaleY > 0
        ? Math.min(4, Math.max(0.25, req.scaleY))
        : 1;
    const scaleZ =
      req.scaleZ !== undefined && Number.isFinite(req.scaleZ) && req.scaleZ > 0
        ? Math.min(4, Math.max(0.25, req.scaleZ))
        : 1;
    if (
      !Number.isSafeInteger(this.nextId) ||
      this.nextId < 1 ||
      this.nextId >= Number.MAX_SAFE_INTEGER
    ) {
      throw new RangeError('sim/building: part id space exhausted');
    }
    const seed =
      req.seed !== undefined && Number.isFinite(req.seed)
        ? req.seed >>> 0
        : (this.nextId * 2654435761) >>> 0;
    const safeCreatedTick = Number.isFinite(currentTick) ? Math.max(0, Math.trunc(currentTick)) : 0;

    const record: BuildingPartRecord = {
      id: this.nextId++,
      kind: req.kind,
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
    };
    this.parts.push(record);
    this.dirty = true;
    return { placed: true, reason: 'ok', part: record };
  }

  clear(): void {
    this.parts.length = 0;
    this.nextId = 1;
    this.dirty = true;
  }

  remove(partId: number): boolean {
    if (!Number.isInteger(partId)) return false;
    for (let i = 0; i < this.parts.length; i++) {
      if (this.parts[i]?.id === partId) {
        this.parts.splice(i, 1);
        this.dirty = true;
        return true;
      }
    }
    return false;
  }

  syncToBuffer(
    buf: BuildingPartInstanceBuffer,
    currentTick: number,
    circumferenceM: number,
    shelterOut: BuildingShelterEvaluation,
  ): void {
    const n = Math.min(this.parts.length, buf.capacity);
    const safeTick = Number.isFinite(currentTick) ? currentTick : 0;
    buf.count = n;
    for (let i = 0; i < n; i++) {
      const p = this.parts[i];
      if (!p) continue;
      buf.ts0[i] = p.pos.ts0;
      buf.s[i] = p.pos.s;
      buf.u[i] = p.pos.u;
      buf.h[i] = p.pos.h;
      buf.yawRad[i] = p.yawRad;
      buf.partKindId[i] = p.kindId;
      buf.scaleX[i] = p.scaleX;
      buf.scaleY[i] = p.scaleY;
      buf.scaleZ[i] = p.scaleZ;
      const created = Number.isFinite(p.createdTick) ? p.createdTick : 0;
      const ageTicks = Math.max(0, safeTick - created);
      p.patina = Math.min(1, ageTicks / 216_000);
      buf.patina[i] = p.patina;
      buf.seed[i] = p.seed;
    }
    evaluateEnclosedShelterInto(this.parts, circumferenceM, buf, shelterOut);
    this.dirty = false;
  }

  exportSnapshot(): BuildingSnapshot {
    const out: BuildingSerializedPart[] = new Array(this.parts.length);
    for (let i = 0; i < this.parts.length; i++) {
      const p = this.parts[i] as BuildingPartRecord;
      out[i] = {
        id: p.id,
        kind: p.kind,
        pos: { ts0: p.pos.ts0, s: p.pos.s, u: p.pos.u, h: p.pos.h },
        yawRad: p.yawRad,
        scaleX: p.scaleX,
        scaleY: p.scaleY,
        scaleZ: p.scaleZ,
        patina: p.patina,
        seed: p.seed,
        createdTick: p.createdTick,
      };
    }
    return { v: BUILDING_SNAPSHOT_VERSION, nextId: this.nextId, parts: out };
  }

  importSnapshot(raw: unknown, circumferenceM: number): boolean {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
    if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) return false;
    const snap = raw as Partial<BuildingSnapshot>;
    if (snap.v !== BUILDING_SNAPSHOT_VERSION || !Array.isArray(snap.parts)) return false;
    this.parts.length = 0;
    let maxId = 0;
    const seenIds = new Set<number>();
    for (let i = 0; i < snap.parts.length && this.parts.length < this.maxParts; i++) {
      const rawPart = snap.parts[i] as Partial<BuildingSerializedPart> | undefined;
      if (!rawPart || !isValidBuildingPartKind(rawPart.kind) || !isPosFinite(rawPart.pos)) continue;
      const pos = normalisePos(
        { ts0: rawPart.pos.ts0, s: rawPart.pos.s, u: rawPart.pos.u, h: rawPart.pos.h },
        circumferenceM,
      );
      if (!isPosFinite(pos)) continue;
      let id: number;
      if (isValidPartId(rawPart.id) && !seenIds.has(rawPart.id)) {
        id = rawPart.id;
      } else {
        let candidate = maxId + 1;
        if (!isValidPartId(candidate) || seenIds.has(candidate)) {
          candidate = 1;
          while (seenIds.has(candidate) && candidate < Number.MAX_SAFE_INTEGER) {
            candidate++;
          }
        }
        if (!isValidPartId(candidate)) continue;
        id = candidate;
      }
      seenIds.add(id);
      if (id > maxId) maxId = id;
      const spec = getBuildingPartSpec(rawPart.kind);
      this.parts.push({
        id,
        kind: rawPart.kind,
        kindId: spec.kindId,
        pos,
        yawRad:
          typeof rawPart.yawRad === 'number' && Number.isFinite(rawPart.yawRad)
            ? wrapRad(rawPart.yawRad)
            : 0,
        scaleX:
          typeof rawPart.scaleX === 'number' &&
          Number.isFinite(rawPart.scaleX) &&
          rawPart.scaleX > 0
            ? Math.min(4, Math.max(0.25, rawPart.scaleX))
            : 1,
        scaleY:
          typeof rawPart.scaleY === 'number' &&
          Number.isFinite(rawPart.scaleY) &&
          rawPart.scaleY > 0
            ? Math.min(4, Math.max(0.25, rawPart.scaleY))
            : 1,
        scaleZ:
          typeof rawPart.scaleZ === 'number' &&
          Number.isFinite(rawPart.scaleZ) &&
          rawPart.scaleZ > 0
            ? Math.min(4, Math.max(0.25, rawPart.scaleZ))
            : 1,
        enclosed: false,
        patina:
          typeof rawPart.patina === 'number' && Number.isFinite(rawPart.patina)
            ? Math.max(0, Math.min(1, rawPart.patina))
            : 0,
        seed:
          typeof rawPart.seed === 'number' && Number.isFinite(rawPart.seed)
            ? rawPart.seed >>> 0
            : id,
        createdTick:
          typeof rawPart.createdTick === 'number' && Number.isFinite(rawPart.createdTick)
            ? Math.max(0, Math.trunc(rawPart.createdTick))
            : 0,
      });
    }
    const fallbackNext = isValidPartId(maxId + 1) ? maxId + 1 : Number.MAX_SAFE_INTEGER;
    this.nextId =
      typeof snap.nextId === 'number' &&
      Number.isSafeInteger(snap.nextId) &&
      snap.nextId > maxId &&
      snap.nextId < Number.MAX_SAFE_INTEGER
        ? snap.nextId
        : fallbackNext;
    this.dirty = true;
    return true;
  }
}

export function tilesForCircumference(circumferenceM: number): number {
  return circumferenceM / TILE_BASE_M;
}
