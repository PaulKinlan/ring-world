// Snapshot export/import validation and deterministic op replay for modular building logs
// (`packages/sim/src/building/log.ts`, #1370).
import type { RingSpec } from '@arcward/core';
import {
  getBuildingPartSpec,
  isValidBuildingMaterial,
  isValidBuildingPartKind,
} from './catalog.ts';
import {
  applyOpToParts,
  clampBuildingScale,
  cloneBuildingOp,
  clonePartRecord,
  isPosFinite,
  isValidPartId,
  MAX_IMPORT_OP_SCAN,
  MAX_IMPORT_PART_SCAN,
  normalizeAuthorString,
  recordFromSerialized,
  sanitizeBuildingAuthor,
  sanitizeBuildingAuthorKind,
  serializePartRecord,
  wrapRad,
} from './log-shared.ts';
import { isBuildingSiteOnOptionBWindow, normaliseBuildingPosSafe } from './option-b.ts';
import {
  BUILDING_MAX_PARTS,
  BUILDING_SNAPSHOT_VERSION,
  type BuildingOp,
  type BuildingPartRecord,
  type BuildingSerializedPart,
  type BuildingSnapshot,
  type ReplayBuildingOpsOptions,
} from './types.ts';

type BuildingSnapshotRing =
  | (Pick<RingSpec, 'circumferenceM'> & Partial<Pick<RingSpec, 'ends' | 'bands' | 'generator'>>)
  | null;

interface ImportedBuildingState {
  nextId: number;
  nextSeq: number;
  parts: BuildingPartRecord[];
  baselineParts: BuildingPartRecord[];
  ops: BuildingOp[];
}

export function buildBuildingSnapshot(
  parts: readonly BuildingPartRecord[],
  ops: readonly BuildingOp[],
  nextId: number,
  nextSeq: number,
): BuildingSnapshot {
  const out: BuildingSerializedPart[] = new Array(parts.length);
  for (let i = 0; i < parts.length; i++) {
    out[i] = serializePartRecord(parts[i] as BuildingPartRecord);
  }
  return {
    v: BUILDING_SNAPSHOT_VERSION,
    nextId,
    parts: out,
    nextSeq,
    ops: ops.map(cloneBuildingOp),
  };
}

export function validateBuildingSnapshotImport(
  raw: unknown,
  circumferenceM: number,
  maxAbsUM: number | undefined,
  ring: BuildingSnapshotRing | undefined,
  maxAllowed: number,
  opCap: number,
): ImportedBuildingState | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) return null;
  if (maxAbsUM !== undefined && (!Number.isFinite(maxAbsUM) || maxAbsUM <= 0)) return null;
  const snap = raw as Partial<BuildingSnapshot>;
  if (snap.v !== BUILDING_SNAPSHOT_VERSION || !Array.isArray(snap.parts)) return null;

  const scanLimit = Math.min(snap.parts.length, Math.max(maxAllowed * 4, MAX_IMPORT_PART_SCAN));
  const imported: BuildingPartRecord[] = [];
  let maxId = 0;
  let maxSeq = 0;
  const seenIds = new Set<number>();
  for (let i = 0; i < scanLimit && imported.length < maxAllowed; i++) {
    const rawPart = snap.parts[i] as Partial<BuildingSerializedPart> | undefined;
    if (
      !rawPart ||
      typeof rawPart !== 'object' ||
      !isValidBuildingPartKind(rawPart.kind) ||
      !isValidBuildingMaterial(rawPart.kind, rawPart.mat)
    ) {
      continue;
    }
    if (!isPosFinite(rawPart.pos)) continue;
    const pos = normaliseBuildingPosSafe(
      { ts0: rawPart.pos.ts0, s: rawPart.pos.s, u: rawPart.pos.u, h: rawPart.pos.h },
      circumferenceM,
    );
    if (!isPosFinite(pos)) continue;
    if (maxAbsUM !== undefined && Math.abs(pos.u) > maxAbsUM) continue;
    if (ring && isBuildingSiteOnOptionBWindow(ring, pos)) continue;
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
    const partAuthor =
      rawPart.author !== undefined ? sanitizeBuildingAuthor(rawPart.author) : undefined;
    const partAuthorKind =
      rawPart.authorKind !== undefined ? sanitizeBuildingAuthorKind(rawPart.authorKind) : undefined;
    const partSeq =
      typeof rawPart.seq === 'number' && isValidPartId(rawPart.seq) ? rawPart.seq : undefined;
    if (partSeq !== undefined && partSeq > maxSeq) maxSeq = partSeq;
    imported.push({
      id,
      kind: rawPart.kind,
      ...(rawPart.mat !== undefined ? { mat: rawPart.mat } : {}),
      kindId: spec.kindId,
      pos,
      yawRad:
        typeof rawPart.yawRad === 'number' && Number.isFinite(rawPart.yawRad)
          ? wrapRad(rawPart.yawRad)
          : 0,
      scaleX: clampBuildingScale(rawPart.scaleX),
      scaleY: clampBuildingScale(rawPart.scaleY),
      scaleZ: clampBuildingScale(rawPart.scaleZ),
      enclosed: false,
      patina:
        typeof rawPart.patina === 'number' && Number.isFinite(rawPart.patina)
          ? Math.max(0, Math.min(1, rawPart.patina))
          : 0,
      seed:
        typeof rawPart.seed === 'number' && Number.isFinite(rawPart.seed) ? rawPart.seed >>> 0 : id,
      createdTick:
        typeof rawPart.createdTick === 'number' && Number.isFinite(rawPart.createdTick)
          ? Math.max(0, Math.trunc(rawPart.createdTick))
          : 0,
      ...(partAuthor !== undefined ? { author: partAuthor } : {}),
      ...(partAuthorKind !== undefined ? { authorKind: partAuthorKind } : {}),
      ...(partSeq !== undefined ? { seq: partSeq } : {}),
    });
  }

  // Validate optional op-log tail against imported parts so tampered ops can never resurrect
  // out-of-bounds or phantom parts that are absent from `snap.parts`.
  const validatedOps: BuildingOp[] = [];
  const placedInOps = new Set<number>();
  let opsValid = Array.isArray(snap.ops) && snap.ops.length > 0;
  if (opsValid && Array.isArray(snap.ops)) {
    const opScan = Math.min(snap.ops.length, MAX_IMPORT_OP_SCAN);
    const seenSeq = new Set<number>();
    let prevSeq = 0;
    for (let i = 0; i < opScan; i++) {
      const rawOp = snap.ops[i] as Partial<BuildingOp> | undefined;
      if (!rawOp || typeof rawOp !== 'object') {
        opsValid = false;
        break;
      }
      const seq = rawOp.seq;
      if (typeof seq !== 'number' || !isValidPartId(seq) || seenSeq.has(seq) || seq <= prevSeq) {
        opsValid = false;
        break;
      }
      seenSeq.add(seq);
      prevSeq = seq;
      if (seq > maxSeq) maxSeq = seq;
      const tick =
        typeof rawOp.tick === 'number' && Number.isFinite(rawOp.tick)
          ? Math.max(0, Math.trunc(rawOp.tick))
          : 0;
      const author = sanitizeBuildingAuthor(rawOp.author);
      const authorKind = sanitizeBuildingAuthorKind(rawOp.authorKind);

      if (rawOp.kind === 'place') {
        const rp = rawOp.part as Partial<BuildingSerializedPart> | undefined;
        if (
          !rp ||
          typeof rp !== 'object' ||
          !isValidPartId(rp.id) ||
          !isValidBuildingPartKind(rp.kind) ||
          !isValidBuildingMaterial(rp.kind, rp.mat) ||
          !isPosFinite(rp.pos)
        ) {
          opsValid = false;
          break;
        }
        const pos = normaliseBuildingPosSafe(
          { ts0: rp.pos.ts0, s: rp.pos.s, u: rp.pos.u, h: rp.pos.h },
          circumferenceM,
        );
        if (
          !isPosFinite(pos) ||
          (maxAbsUM !== undefined && Math.abs(pos.u) > maxAbsUM) ||
          (ring && isBuildingSiteOnOptionBWindow(ring, pos))
        ) {
          opsValid = false;
          break;
        }
        placedInOps.add(rp.id);
        if (rp.id > maxId) maxId = rp.id;
        validatedOps.push({
          kind: 'place',
          seq,
          tick,
          author,
          authorKind,
          part: {
            id: rp.id,
            kind: rp.kind,
            ...(rp.mat !== undefined ? { mat: rp.mat } : {}),
            pos,
            yawRad:
              typeof rp.yawRad === 'number' && Number.isFinite(rp.yawRad) ? wrapRad(rp.yawRad) : 0,
            scaleX: clampBuildingScale(rp.scaleX),
            scaleY: clampBuildingScale(rp.scaleY),
            scaleZ: clampBuildingScale(rp.scaleZ),
            patina:
              typeof rp.patina === 'number' && Number.isFinite(rp.patina)
                ? Math.max(0, Math.min(1, rp.patina))
                : 0,
            seed: typeof rp.seed === 'number' && Number.isFinite(rp.seed) ? rp.seed >>> 0 : rp.id,
            createdTick:
              typeof rp.createdTick === 'number' && Number.isFinite(rp.createdTick)
                ? Math.max(0, Math.trunc(rp.createdTick))
                : tick,
            author,
            authorKind,
            seq,
          },
        });
      } else if (rawOp.kind === 'remove') {
        if (!isValidPartId(rawOp.partId)) {
          opsValid = false;
          break;
        }
        validatedOps.push({
          kind: 'remove',
          seq,
          tick,
          author,
          authorKind,
          partId: rawOp.partId,
        });
      } else {
        opsValid = false;
        break;
      }
    }
    if (snap.ops.length > opCap) {
      opsValid = false;
    }
  }

  let acceptedBaseline: BuildingPartRecord[] = [];
  let acceptedOps: BuildingOp[] = [];
  if (opsValid) {
    const candidateBaseline: BuildingPartRecord[] = [];
    for (let i = 0; i < imported.length; i++) {
      const p = imported[i] as BuildingPartRecord;
      if (!placedInOps.has(p.id)) candidateBaseline.push(clonePartRecord(p));
    }
    const checkParts: BuildingPartRecord[] = candidateBaseline.map(clonePartRecord);
    for (let i = 0; i < validatedOps.length; i++) {
      applyOpToParts(checkParts, validatedOps[i] as BuildingOp, maxAllowed);
    }
    const matchesImported =
      checkParts.length === imported.length && checkParts.every((cp) => seenIds.has(cp.id));
    if (matchesImported) {
      acceptedBaseline = candidateBaseline;
      acceptedOps = validatedOps;
    } else {
      acceptedBaseline = imported.map(clonePartRecord);
      acceptedOps = [];
    }
  } else {
    acceptedBaseline = imported.map(clonePartRecord);
    acceptedOps = [];
  }

  const fallbackNext = isValidPartId(maxId + 1) ? maxId + 1 : Number.MAX_SAFE_INTEGER;
  const fallbackNextSeq = isValidPartId(maxSeq + 1) ? maxSeq + 1 : Number.MAX_SAFE_INTEGER;
  return {
    parts: imported,
    baselineParts: acceptedBaseline,
    ops: acceptedOps,
    nextId:
      typeof snap.nextId === 'number' &&
      Number.isSafeInteger(snap.nextId) &&
      snap.nextId > maxId &&
      snap.nextId < Number.MAX_SAFE_INTEGER
        ? snap.nextId
        : fallbackNext,
    nextSeq:
      typeof snap.nextSeq === 'number' &&
      Number.isSafeInteger(snap.nextSeq) &&
      snap.nextSeq > maxSeq &&
      snap.nextSeq < Number.MAX_SAFE_INTEGER
        ? snap.nextSeq
        : fallbackNextSeq,
  };
}

/**
 * Replays a deterministic sequence of `BuildingOp`s into a fresh array of `BuildingPartRecord`s
 * without mutating live world state (supports `excludeAuthor` for offline moderation replay).
 */
export function replayBuildingOps(
  ops: readonly BuildingOp[],
  circumferenceM: number,
  opts: ReplayBuildingOpsOptions = {},
): BuildingPartRecord[] {
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) return [];
  const maxParts =
    opts.maxParts !== undefined && Number.isFinite(opts.maxParts) && opts.maxParts > 0
      ? Math.trunc(opts.maxParts)
      : BUILDING_MAX_PARTS;
  const maxAbsUM =
    opts.maxAbsUM !== undefined && Number.isFinite(opts.maxAbsUM) && opts.maxAbsUM > 0
      ? opts.maxAbsUM
      : undefined;
  const exclude =
    opts.excludeAuthor !== undefined ? normalizeAuthorString(opts.excludeAuthor) : null;

  const out: BuildingPartRecord[] = [];
  if (Array.isArray(opts.baseline)) {
    for (let i = 0; i < opts.baseline.length && out.length < maxParts; i++) {
      const bp = opts.baseline[i];
      if (
        !bp ||
        typeof bp !== 'object' ||
        !isValidPartId(bp.id) ||
        !isValidBuildingPartKind(bp.kind) ||
        !isValidBuildingMaterial(bp.kind, bp.mat)
      ) {
        continue;
      }
      const author = sanitizeBuildingAuthor(bp.author);
      if (exclude !== null && author === exclude) continue;
      if (!isPosFinite(bp.pos)) continue;
      const pos = normaliseBuildingPosSafe(
        { ts0: bp.pos.ts0, s: bp.pos.s, u: bp.pos.u, h: bp.pos.h },
        circumferenceM,
      );
      if (!isPosFinite(pos) || (maxAbsUM !== undefined && Math.abs(pos.u) > maxAbsUM)) continue;
      out.push(
        recordFromSerialized({
          ...bp,
          pos,
          author,
          authorKind: sanitizeBuildingAuthorKind(bp.authorKind),
        }),
      );
    }
  }

  if (!Array.isArray(ops)) return out;
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i];
    if (!op || typeof op !== 'object') continue;
    const author = sanitizeBuildingAuthor(op.author);
    if (exclude !== null && author === exclude) continue;
    if (op.kind === 'place') {
      const rp = op.part;
      if (
        !rp ||
        typeof rp !== 'object' ||
        !isValidPartId(rp.id) ||
        !isValidBuildingPartKind(rp.kind) ||
        !isValidBuildingMaterial(rp.kind, rp.mat) ||
        !isPosFinite(rp.pos)
      ) {
        continue;
      }
      const pos = normaliseBuildingPosSafe(
        { ts0: rp.pos.ts0, s: rp.pos.s, u: rp.pos.u, h: rp.pos.h },
        circumferenceM,
      );
      if (!isPosFinite(pos) || (maxAbsUM !== undefined && Math.abs(pos.u) > maxAbsUM)) continue;
      applyOpToParts(
        out,
        {
          kind: 'place',
          seq: op.seq,
          tick: op.tick,
          author,
          authorKind: sanitizeBuildingAuthorKind(op.authorKind),
          part: {
            ...rp,
            pos,
            author,
            authorKind: sanitizeBuildingAuthorKind(op.authorKind),
          },
        },
        maxParts,
      );
    } else if (op.kind === 'remove' && isValidPartId(op.partId)) {
      applyOpToParts(out, op, maxParts);
    }
  }
  return out;
}
