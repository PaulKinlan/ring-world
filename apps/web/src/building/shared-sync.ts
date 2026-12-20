// Stateful bridge synchronizing `?flags=building` parts with `/w/<ring>` shared-edits
// ops and deltas (`optimistic`, `confirmed`, `remote`, `rollback`, `filter`, `reset`, #6195).
import type { RingPos, RingSpec } from '@arcward/core';
import {
  buildingPlaceToSharedOp,
  buildingRemoveToSharedOp,
  createSharedClientOpId,
  createSharedToolEntityId,
  dispatchSharedToolOp,
  isLocalSharedAuthor,
  readActiveSharedEdits,
  reconcileActiveBuildOps,
  sharedOpToBuildingPlace,
} from '../shared-edits/player-tools.ts';
import type { SharedEditDeltaEventDetail, SharedEditOverlayEntry } from '../shared-edits/types.ts';
import {
  BUILDING_MAX_PARTS,
  BUILDING_PART_KIND_ID,
  type BuildingPartKind,
  type BuildingPartRecord,
  normalizeBuildingYawDeg,
} from './types.ts';

const DEG_TO_RAD = Math.PI / 180;

export interface SharedPartMeta {
  readonly entityId: string;
  readonly owner: 'local' | 'remote';
}

interface BuildingSharedSyncHost {
  readonly doc: Document | undefined;
  readonly getSpec: () => RingSpec | undefined;
  readonly getRingKey: () => string;
  readonly getParts: () => BuildingPartRecord[];
  readonly allocatePartId: () => number;
  readonly hashSeed: (seq: number, kindId: number, ts0: number, u: number) => number;
  readonly isWindowBlocked: (spec: RingSpec, pos: RingPos) => boolean;
  readonly getHeldEntityId: () => string | null;
  readonly onPulseRemoved: (partId: number) => void;
  readonly setStatusMessage: (msg: string) => void;
  readonly publish: () => void;
}

export class BuildingSharedSync {
  readonly #host: BuildingSharedSyncHost;
  #active = false;
  #ringKey = '';
  readonly #entityIdByPartId = new Map<number, string>();
  readonly #partIdByEntityId = new Map<string, number>();
  readonly #ownerByEntityId = new Map<string, 'local' | 'remote'>();
  readonly #pendingPlace = new Map<
    string,
    { readonly prevPart: BuildingPartRecord | null; readonly entityId: string }
  >();
  readonly #pendingRemove = new Map<
    string,
    {
      readonly removedPart: BuildingPartRecord;
      readonly owner: 'local' | 'remote';
      readonly entityId: string;
    }
  >();
  readonly #knownClientOpIds = new Set<string>();

  constructor(host: BuildingSharedSyncHost) {
    this.#host = host;
  }

  get active(): boolean {
    return this.#active;
  }

  /** Match the live session's winning edits, not the undo map (which defaults
   * missing ownership to local). Called on data changes, never on aim frames. */
  packOwnership(mask: Uint8Array, viewer: string | null): void {
    mask.fill(0);
    if (!this.#active || (!viewer && this.#pendingPlace.size === 0)) return;
    const snapshot = readActiveSharedEdits(this.#host.doc, this.#ringKey);
    if (!snapshot.available) return;
    const local = new Map<string, SharedEditOverlayEntry>();
    for (const op of reconcileActiveBuildOps(snapshot.ops)) {
      const pending = this.#pendingPlace.get(op.clientOpId);
      const ours =
        op.state === 'pending'
          ? pending?.prevPart === null && pending.entityId === op.entityId
          : viewer && op.verifiedAuthorId === viewer;
      if (ours) {
        local.set(op.entityId, op);
      }
    }
    const parts = this.#host.getParts();
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      if (!part) continue;
      const entity = this.#entityIdByPartId.get(part.id);
      const op = entity && local.get(entity);
      const row = op && sharedOpToBuildingPlace(op);
      if (
        row &&
        row.kind === part.kind &&
        row.yawDeg * DEG_TO_RAD === part.yawRad &&
        row.pos.ts0 === part.pos.ts0 &&
        row.pos.s === part.pos.s &&
        row.pos.u === part.pos.u &&
        row.pos.h === part.pos.h
      ) {
        mask[i] = 1;
      }
    }
  }

  resetRing(active: boolean, ringKey: string): void {
    this.#active = active;
    this.#ringKey = ringKey;
    this.#entityIdByPartId.clear();
    this.#partIdByEntityId.clear();
    this.#ownerByEntityId.clear();
    this.#pendingPlace.clear();
    this.#pendingRemove.clear();
    this.#knownClientOpIds.clear();
  }

  takePartMeta(partId: number): SharedPartMeta | null {
    const entityId = this.#entityIdByPartId.get(partId);
    if (!entityId) return null;
    const owner = this.#ownerByEntityId.get(entityId) ?? 'local';
    this.#entityIdByPartId.delete(partId);
    this.#partIdByEntityId.delete(entityId);
    this.#ownerByEntityId.delete(entityId);
    return { entityId, owner };
  }

  restorePartMeta(partId: number, meta: SharedPartMeta | null | undefined): void {
    if (!meta) return;
    this.#entityIdByPartId.set(partId, meta.entityId);
    this.#partIdByEntityId.set(meta.entityId, partId);
    this.#ownerByEntityId.set(meta.entityId, meta.owner);
  }

  findLastLocalPartIndex(parts: readonly BuildingPartRecord[]): number {
    if (!this.#active) return parts.length - 1;
    for (let i = parts.length - 1; i >= 0; i--) {
      const p = parts[i];
      if (!p) continue;
      const eid = this.#entityIdByPartId.get(p.id);
      if (!eid || this.#ownerByEntityId.get(eid) !== 'remote') return i;
    }
    return -1;
  }

  onLocalPlace(rec: BuildingPartRecord, yawDeg: number): void {
    if (!this.#active) return;
    const entityId = createSharedToolEntityId('bld');
    const clientOpId = createSharedClientOpId('bld');
    const op = buildingPlaceToSharedOp({
      kind: rec.kind,
      mat: rec.mat,
      pos: rec.pos,
      yawDeg,
      entityId,
      clientOpId,
    });
    if (!op) return;
    this.#entityIdByPartId.set(rec.id, entityId);
    this.#partIdByEntityId.set(entityId, rec.id);
    this.#ownerByEntityId.set(entityId, 'local');
    this.#knownClientOpIds.add(clientOpId);
    this.#pendingPlace.set(clientOpId, { prevPart: null, entityId });
    dispatchSharedToolOp(this.#host.doc, op, this.#ringKey);
  }

  onLocalRotate(prevRec: BuildingPartRecord, nextRec: BuildingPartRecord, yawDeg: number): void {
    if (!this.#active) return;
    const entityId = this.#entityIdByPartId.get(nextRec.id);
    if (!entityId) return;
    const clientOpId = createSharedClientOpId('bld');
    const op = buildingPlaceToSharedOp({
      kind: nextRec.kind,
      mat: nextRec.mat,
      pos: nextRec.pos,
      yawDeg,
      entityId,
      clientOpId,
    });
    if (!op) return;
    this.#knownClientOpIds.add(clientOpId);
    this.#pendingPlace.set(clientOpId, { prevPart: { ...prevRec }, entityId });
    dispatchSharedToolOp(this.#host.doc, op, this.#ringKey);
  }

  onLocalRemove(
    removedRec: BuildingPartRecord,
    spec: RingSpec | undefined,
    explicitMeta?: SharedPartMeta | null,
  ): void {
    const meta = explicitMeta ?? this.takePartMeta(removedRec.id);
    if (!this.#active || !meta || !spec) return;
    const clientOpId = createSharedClientOpId('bld');
    this.#knownClientOpIds.add(clientOpId);
    this.#pendingRemove.set(clientOpId, {
      removedPart: { ...removedRec },
      owner: meta.owner,
      entityId: meta.entityId,
    });
    dispatchSharedToolOp(
      this.#host.doc,
      buildingRemoveToSharedOp({
        pos: removedRec.pos,
        entityId: meta.entityId,
        circumferenceM: spec.circumferenceM,
        clientOpId,
      }),
      this.#ringKey,
    );
  }

  hydrateFromHost(): void {
    if (!this.#active || !this.#ringKey) return;
    const snapshot = readActiveSharedEdits(this.#host.doc, this.#ringKey);
    if (!snapshot.available) return;
    if (this.#reconcileFromActiveOps(snapshot.ops)) {
      this.#host.publish();
    }
  }

  handleDeltaEvent(ev: Event): void {
    if (!this.#active) return;
    const detail = (ev as CustomEvent<SharedEditDeltaEventDetail> | undefined)?.detail;
    if (!detail || typeof detail !== 'object') return;
    const rk = this.#host.getRingKey();
    if (detail.ringKey && rk && detail.ringKey !== rk) return;

    if (detail.reason === 'filter' || detail.reason === 'reset') {
      const snapshot = readActiveSharedEdits(this.#host.doc, rk);
      if (snapshot.available && this.#reconcileFromActiveOps(snapshot.ops)) {
        this.#host.publish();
      }
      return;
    }

    if (detail.reason === 'rollback') {
      if (this.#applyRollback(detail)) {
        this.#host.publish();
      }
      return;
    }

    const op = detail.op;
    if (op?.kind !== 'build') return;
    if (detail.reason === 'confirmed') {
      this.#pendingPlace.delete(op.clientOpId);
      this.#pendingRemove.delete(op.clientOpId);
      this.#knownClientOpIds.add(op.clientOpId);
      return;
    }
    if (detail.reason === 'optimistic' && this.#knownClientOpIds.has(op.clientOpId)) {
      return;
    }
    if (this.#knownClientOpIds.has(op.clientOpId)) return;
    this.#knownClientOpIds.add(op.clientOpId);
    if (this.#applySingleOp(op, isLocalSharedAuthor(this.#host.doc, op) ? 'local' : 'remote')) {
      this.#host.publish();
    }
  }

  #buildRecordFromParsed(
    id: number,
    kind: BuildingPartKind,
    pos: RingPos,
    yawDeg: number,
    existing?: BuildingPartRecord,
  ): BuildingPartRecord {
    const normDeg = normalizeBuildingYawDeg(yawDeg);
    const kindId = BUILDING_PART_KIND_ID[kind];
    return {
      id,
      kind,
      kindId,
      pos,
      yawRad: normDeg * DEG_TO_RAD,
      scaleX: existing?.scaleX ?? 1,
      scaleY: existing?.scaleY ?? 1,
      scaleZ: existing?.scaleZ ?? 1,
      enclosed: existing?.enclosed ?? false,
      patina: existing?.patina ?? 0,
      seed: existing ? existing.seed : this.#host.hashSeed(id, kindId, pos.ts0, pos.u),
      createdTick: existing?.createdTick ?? 0,
    };
  }

  #applySingleOp(entry: SharedEditOverlayEntry, defaultOwner: 'local' | 'remote'): boolean {
    const spec = this.#host.getSpec();
    if (!spec) return false;
    const parts = this.#host.getParts();

    if (entry.action === 'place') {
      const parsed = sharedOpToBuildingPlace(entry);
      if (!parsed || this.#host.isWindowBlocked(spec, parsed.pos)) return false;
      if (this.#host.getHeldEntityId() === parsed.entityId) return false;
      const existingPartId = this.#partIdByEntityId.get(parsed.entityId);
      if (existingPartId !== undefined) {
        const idx = parts.findIndex((p) => p.id === existingPartId);
        if (idx >= 0 && parts[idx]) {
          parts[idx] = this.#buildRecordFromParsed(
            existingPartId,
            parsed.kind,
            parsed.pos,
            parsed.yawDeg,
            parts[idx],
          );
          return true;
        }
      }
      if (parts.length >= BUILDING_MAX_PARTS) return false;
      const newId = this.#host.allocatePartId();
      parts.push(this.#buildRecordFromParsed(newId, parsed.kind, parsed.pos, parsed.yawDeg));
      this.#entityIdByPartId.set(newId, parsed.entityId);
      this.#partIdByEntityId.set(parsed.entityId, newId);
      this.#ownerByEntityId.set(parsed.entityId, defaultOwner);
      return true;
    }

    if (entry.action === 'remove') {
      const existingPartId = this.#partIdByEntityId.get(entry.entityId);
      if (existingPartId === undefined) return false;
      const idx = parts.findIndex((p) => p.id === existingPartId);
      this.#partIdByEntityId.delete(entry.entityId);
      this.#entityIdByPartId.delete(existingPartId);
      this.#ownerByEntityId.delete(entry.entityId);
      if (idx < 0) return false;
      parts.splice(idx, 1);
      this.#host.onPulseRemoved(existingPartId);
      return true;
    }

    return false;
  }

  #applyRollback(detail: SharedEditDeltaEventDetail): boolean {
    const op = detail.op;
    if (!op) {
      const snapshot = readActiveSharedEdits(this.#host.doc, this.#host.getRingKey());
      if (!snapshot.available) return false;
      const changed = this.#reconcileFromActiveOps(snapshot.ops);
      if (changed && detail.message) this.#host.setStatusMessage(detail.message);
      return changed;
    }
    if (op.kind !== 'build') return false;
    const parts = this.#host.getParts();

    const placeSnap = this.#pendingPlace.get(op.clientOpId);
    if (placeSnap) {
      this.#pendingPlace.delete(op.clientOpId);
      const partId = this.#partIdByEntityId.get(placeSnap.entityId);
      if (placeSnap.prevPart) {
        if (partId !== undefined) {
          const idx = parts.findIndex((p) => p.id === partId);
          if (idx >= 0) parts[idx] = placeSnap.prevPart;
        }
      } else if (partId !== undefined) {
        const idx = parts.findIndex((p) => p.id === partId);
        if (idx >= 0) parts.splice(idx, 1);
        this.#entityIdByPartId.delete(partId);
        this.#partIdByEntityId.delete(placeSnap.entityId);
        this.#ownerByEntityId.delete(placeSnap.entityId);
        this.#host.onPulseRemoved(partId);
      }
      this.#host.setStatusMessage(detail.message || 'Shared build rolled back');
      return true;
    }

    const removeSnap = this.#pendingRemove.get(op.clientOpId);
    if (removeSnap) {
      this.#pendingRemove.delete(op.clientOpId);
      if (!this.#partIdByEntityId.has(removeSnap.entityId) && parts.length < BUILDING_MAX_PARTS) {
        parts.push(removeSnap.removedPart);
        this.#entityIdByPartId.set(removeSnap.removedPart.id, removeSnap.entityId);
        this.#partIdByEntityId.set(removeSnap.entityId, removeSnap.removedPart.id);
        this.#ownerByEntityId.set(removeSnap.entityId, removeSnap.owner);
      }
      this.#host.setStatusMessage(detail.message || 'Shared build removal blocked');
      return true;
    }

    // Moderator rollback or external rollback of an already-applied place op.
    if (op.action === 'place') {
      const partId = this.#partIdByEntityId.get(op.entityId);
      if (partId !== undefined) {
        const idx = parts.findIndex((p) => p.id === partId);
        if (idx >= 0) parts.splice(idx, 1);
        this.#entityIdByPartId.delete(partId);
        this.#partIdByEntityId.delete(op.entityId);
        this.#ownerByEntityId.delete(op.entityId);
        this.#host.onPulseRemoved(partId);
        if (detail.message) this.#host.setStatusMessage(detail.message);
        return true;
      }
    }

    return false;
  }

  #reconcileFromActiveOps(ops: readonly SharedEditOverlayEntry[]): boolean {
    const spec = this.#host.getSpec();
    if (!spec) return false;
    const activeBuilds = reconcileActiveBuildOps(ops);
    const desired = new Map<
      string,
      {
        op: SharedEditOverlayEntry;
        parsed: NonNullable<ReturnType<typeof sharedOpToBuildingPlace>>;
      }
    >();
    for (const op of activeBuilds) {
      this.#knownClientOpIds.add(op.clientOpId);
      const parsed = sharedOpToBuildingPlace(op);
      if (!parsed || this.#host.isWindowBlocked(spec, parsed.pos)) continue;
      desired.set(parsed.entityId, { op, parsed });
    }

    const parts = this.#host.getParts();
    const heldEntityId = this.#host.getHeldEntityId();
    let changed = false;

    for (let i = parts.length - 1; i >= 0; i--) {
      const part = parts[i];
      if (!part) continue;
      const eid = this.#entityIdByPartId.get(part.id);
      // Expanded kinds and custom finishes have no shared entity to reconcile.
      if (!eid || desired.has(eid)) continue;
      parts.splice(i, 1);
      this.#entityIdByPartId.delete(part.id);
      this.#partIdByEntityId.delete(eid);
      this.#ownerByEntityId.delete(eid);
      this.#host.onPulseRemoved(part.id);
      changed = true;
    }

    for (const [eid, { op, parsed }] of desired) {
      if (heldEntityId === eid) continue;
      const existingPartId = this.#partIdByEntityId.get(eid);
      if (existingPartId !== undefined) {
        const idx = parts.findIndex((p) => p.id === existingPartId);
        const cur = idx >= 0 ? parts[idx] : undefined;
        if (cur) {
          const nextRec = this.#buildRecordFromParsed(
            existingPartId,
            parsed.kind,
            parsed.pos,
            parsed.yawDeg,
            cur,
          );
          if (
            cur.kind !== nextRec.kind ||
            cur.yawRad !== nextRec.yawRad ||
            cur.pos.ts0 !== nextRec.pos.ts0 ||
            cur.pos.s !== nextRec.pos.s ||
            cur.pos.u !== nextRec.pos.u ||
            cur.pos.h !== nextRec.pos.h
          ) {
            parts[idx] = nextRec;
            changed = true;
          }
          continue;
        }
      }
      if (parts.length >= BUILDING_MAX_PARTS) break;
      const newId = this.#host.allocatePartId();
      parts.push(this.#buildRecordFromParsed(newId, parsed.kind, parsed.pos, parsed.yawDeg));
      this.#entityIdByPartId.set(newId, eid);
      this.#partIdByEntityId.set(eid, newId);
      this.#ownerByEntityId.set(eid, isLocalSharedAuthor(this.#host.doc, op) ? 'local' : 'remote');
      changed = true;
    }

    return changed;
  }
}
