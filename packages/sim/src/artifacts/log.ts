// Deterministic op-log, placement validation, spatial visibility/chime-audio queries,
// weathering patina, and atomic snapshot import/export for physical world artifacts (#194).
import type { RingKey, RingPos, RingSpec, Water } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { CairnPhrase } from '../cairns/phrases.ts';
import type { Clock } from '../core/types.ts';
import { stepRiverBottle } from './advect.ts';
import { replayOpsIntoState } from './log-replay.ts';
import {
  type ArtifactValidationContext,
  cloneBottle,
  cloneChime,
  cloneOp,
  clonePhrase,
  clonePos,
  computeArtifactPatina,
  computeChimeSeed,
  isValidId,
  isValidSeq,
  normArtifactPos,
  pushCappedOp,
  sanitizeAuthor,
} from './log-shared.ts';
import {
  buildArtifactSnapshot,
  parseArtifactSnapshot,
  reanchorArtifactEntries,
} from './log-snapshot.ts';
import {
  type ChimeSpatialCache,
  queryAudibleChimesCached,
  queryVisibleArtifactsCached,
  type VisibleSpatialCache,
} from './log-spatial.ts';
import { validateBottlePlacementCounted, validateChimePlacementCounted } from './log-validate.ts';
import {
  ARTIFACT_AUTHOR_LOCAL,
  type ArtifactOp,
  type ArtifactRecord,
  type ArtifactRejectReason,
  type ArtifactSnapshot,
  type AudibleChime,
  type BottleRecord,
  type ChimeMaterial,
  type ChimeRecord,
  type ChimeScale,
  type PlaceBottleRequest,
  type PlaceChimeRequest,
  type VisibleArtifact,
} from './types.ts';

export { type ArtifactValidationContext, computeArtifactPatina, computeChimeSeed };

/** Validates a river-bottle drop request against closed phrase, river/stream depth, bounds, reach, cooldown, zones, and capacity. */
export function validateBottlePlacement(
  log: RingArtifactLog,
  req: PlaceBottleRequest,
  ctx: ArtifactValidationContext,
): ArtifactRejectReason | null {
  return validateBottlePlacementCounted(log.bottleCount, req, ctx);
}

/** Validates a wind-chime hang request against closed enums, dry/shallow ground, bounds, reach, cooldown, zones, and capacity. */
export function validateChimePlacement(
  log: RingArtifactLog,
  req: PlaceChimeRequest,
  ctx: ArtifactValidationContext,
): ArtifactRejectReason | null {
  return validateChimePlacementCounted(log.chimeCount, req, ctx);
}

/** Per-ring deterministic artifact op-log, active spatial index, and drifting bottle registry. */
export class RingArtifactLog {
  readonly ringKey: RingKey;
  readonly #bottles = new Map<string, BottleRecord>();
  readonly #drifting = new Map<string, BottleRecord>();
  readonly #chimes = new Map<string, ChimeRecord>();
  readonly #ops: ArtifactOp[] = [];
  #nextSeq = 1;
  #dirty = false;
  readonly #visCache: VisibleSpatialCache = { buf: null, records: [], dirty: true };
  readonly #chimeCache: ChimeSpatialCache = { buf: null, records: [], dirty: true };

  constructor(ringKey: RingKey) {
    this.ringKey = ringKey;
  }

  get bottleCount(): number {
    return this.#bottles.size;
  }

  get driftingCount(): number {
    return this.#drifting.size;
  }

  get chimeCount(): number {
    return this.#chimes.size;
  }

  get count(): number {
    return this.#bottles.size + this.#chimes.size;
  }

  get nextSeq(): number {
    return this.#nextSeq;
  }

  get dirty(): boolean {
    return this.#dirty;
  }

  clearDirty(): void {
    this.#dirty = false;
  }

  get(id: string): ArtifactRecord | null {
    const b = this.#bottles.get(id);
    if (b) return cloneBottle(b);
    const c = this.#chimes.get(id);
    return c ? cloneChime(c) : null;
  }

  list(): ArtifactRecord[] {
    const out: ArtifactRecord[] = [];
    for (const b of this.#bottles.values()) out.push(cloneBottle(b));
    for (const c of this.#chimes.values()) out.push(cloneChime(c));
    out.sort((a, b) => a.seq - b.seq);
    return out;
  }

  #allocSeq(explicitSeq?: number): number {
    if (this.#nextSeq >= Number.MAX_SAFE_INTEGER) {
      throw new RangeError('artifact sequence space exhausted');
    }
    const seq =
      explicitSeq !== undefined && isValidSeq(explicitSeq) && explicitSeq >= this.#nextSeq
        ? explicitSeq
        : this.#nextSeq;
    this.#nextSeq = seq + 1;
    return seq;
  }

  /** Appends a `place-bottle` op and registers the active drifting bottle. */
  applyPlaceBottle(
    pos: RingPos,
    phrase: Readonly<CairnPhrase>,
    simTimeS: number,
    circumferenceM: number,
    author = ARTIFACT_AUTHOR_LOCAL,
    explicitId?: string,
    explicitSeq?: number,
  ): { readonly bottle: BottleRecord; readonly op: ArtifactOp } {
    const seq = this.#allocSeq(explicitSeq);
    const id = isValidId(explicitId) ? explicitId : `b:${seq}`;
    const safeSimS = Number.isFinite(simTimeS) ? simTimeS : 0;
    const safeAuthor = sanitizeAuthor(author);
    const normPos = normArtifactPos(pos, circumferenceM);
    const safePhrase = clonePhrase(phrase);

    // Ensure unique id across both bottles and chimes if explicitId matched.
    this.#chimes.delete(id);
    const record: BottleRecord = {
      id,
      kind: 'bottle',
      originPos: clonePos(normPos),
      pos: normPos,
      phrase: safePhrase,
      state: 'drifting',
      traveledM: 0,
      author: safeAuthor,
      createdSimS: safeSimS,
      lastSimS: safeSimS,
      seq,
    };
    this.#bottles.set(id, record);
    this.#drifting.set(id, record);

    const op: ArtifactOp = {
      kind: 'place-bottle',
      seq,
      author: safeAuthor,
      simTimeS: safeSimS,
      id,
      pos: clonePos(normPos),
      phrase: clonePhrase(safePhrase),
    };
    pushCappedOp(this.#ops, op);
    this.#dirty = true;
    this.#visCache.dirty = true;
    this.#chimeCache.dirty = true;
    obs.count('artifacts.place', 1);
    obs.event('artifacts.place', { id, kind: 'bottle', seq });
    return { bottle: cloneBottle(record), op: cloneOp(op) };
  }

  /** Appends a `place-chime` op and registers the wind chime. */
  applyPlaceChime(
    pos: RingPos,
    scale: ChimeScale,
    material: ChimeMaterial,
    simTimeS: number,
    circumferenceM: number,
    author = ARTIFACT_AUTHOR_LOCAL,
    explicitId?: string,
    explicitSeq?: number,
  ): { readonly chime: ChimeRecord; readonly op: ArtifactOp } {
    const seq = this.#allocSeq(explicitSeq);
    const id = isValidId(explicitId) ? explicitId : `ch:${seq}`;
    const safeSimS = Number.isFinite(simTimeS) ? simTimeS : 0;
    const safeAuthor = sanitizeAuthor(author);
    const normPos = normArtifactPos(pos, circumferenceM);

    this.#bottles.delete(id);
    this.#drifting.delete(id);
    const record: ChimeRecord = {
      id,
      kind: 'chime',
      pos: normPos,
      scale,
      material,
      author: safeAuthor,
      createdSimS: safeSimS,
      seq,
    };
    this.#chimes.set(id, record);

    const op: ArtifactOp = {
      kind: 'place-chime',
      seq,
      author: safeAuthor,
      simTimeS: safeSimS,
      id,
      pos: clonePos(normPos),
      scale,
      material,
    };
    pushCappedOp(this.#ops, op);
    this.#dirty = true;
    this.#visCache.dirty = true;
    this.#chimeCache.dirty = true;
    obs.count('artifacts.place', 1);
    obs.event('artifacts.place', { id, kind: 'chime', seq, scale, material });
    return { chime: cloneChime(record), op: cloneOp(op) };
  }

  /** Removes a bottle or chime by `id`, recording a deterministic `remove` op. */
  applyRemove(
    id: string,
    simTimeS: number,
    author = ARTIFACT_AUTHOR_LOCAL,
    explicitSeq?: number,
  ): ArtifactOp | null {
    const bottle = this.#bottles.get(id);
    const chime = this.#chimes.get(id);
    if (!bottle && !chime) return null;
    const kind = bottle ? 'bottle' : 'chime';
    if (bottle) {
      this.#bottles.delete(id);
      this.#drifting.delete(id);
    } else {
      this.#chimes.delete(id);
    }

    const seq = this.#allocSeq(explicitSeq);
    const safeSimS = Number.isFinite(simTimeS) ? simTimeS : 0;
    const op: ArtifactOp = {
      kind: 'remove',
      seq,
      author: sanitizeAuthor(author),
      simTimeS: safeSimS,
      id,
    };
    pushCappedOp(this.#ops, op);
    this.#dirty = true;
    this.#visCache.dirty = true;
    this.#chimeCache.dirty = true;
    obs.count('artifacts.remove', 1);
    obs.event('artifacts.remove', { id, kind, seq });
    return cloneOp(op);
  }

  /**
   * Advances all `'drifting'` bottles by `dtS`. Strictly O(1) zero-allocation when `#drifting.size === 0`.
   * @returns number of bottles that transitioned to `'beached'` during this step.
   */
  stepDrifting(
    spec: Pick<RingSpec, 'circumferenceM' | 'widthM'> &
      Partial<Pick<RingSpec, 'ends' | 'bands' | 'generator'>>,
    water: Water,
    dtS: number,
  ): number {
    if (this.#drifting.size === 0) return 0;
    let settled = 0;
    let changed = false;
    for (const bottle of this.#drifting.values()) {
      const stepped = stepRiverBottle(bottle, spec, water, dtS);
      if (stepped) changed = true;
      if (bottle.state !== 'drifting') {
        this.#drifting.delete(bottle.id);
        settled++;
        obs.count('artifacts.bottle.settle', 1);
        obs.event('artifacts.bottle.settle', {
          id: bottle.id,
          traveledM: Math.round(bottle.traveledM * 100) / 100,
          seq: bottle.seq,
        });
      }
    }
    if (changed) {
      this.#dirty = true;
      this.#visCache.dirty = true;
    }
    return settled;
  }

  /**
   * Queries visible bottles (`<= 4 km`) and wind chimes (`<= 6 km`) across the `s = 0` seam,
   * ordered by nearest distance then `id`.
   */
  queryVisible(
    spec: Pick<RingSpec, 'circumferenceM'> &
      Partial<Pick<RingSpec, 'ends' | 'bands' | 'generator'>>,
    origin: RingPos,
    simTimeS: number,
    maxCount = 12,
  ): VisibleArtifact[] {
    return queryVisibleArtifactsCached(
      this.#visCache,
      this.#bottles,
      this.#chimes,
      spec,
      origin,
      simTimeS,
      maxCount,
    );
  }

  /**
   * Queries audible wind chimes inside `CHIME_AUDIBLE_RANGE_M` (`180 m`) with smooth distance
   * attenuation and camera-frame stereo panning (`right = (-sin(yaw), cos(yaw))`), nearest first.
   * Honestly silent (`[]`) on airless vacuum rings and excludes Option B glass-bay chimes.
   */
  queryAudibleChimes(
    spec: Pick<RingSpec, 'circumferenceM'> &
      Partial<Pick<RingSpec, 'atmosphere' | 'ends' | 'bands' | 'generator'>>,
    listenerPos: RingPos,
    listenerYaw: number,
  ): AudibleChime[] {
    return queryAudibleChimesCached(this.#chimeCache, this.#chimes, spec, listenerPos, listenerYaw);
  }

  /** Deep-cloned plain-object snapshot safe for `structuredClone` and OPFS JSON storage. */
  exportSnapshot(): ArtifactSnapshot {
    return buildArtifactSnapshot(
      this.ringKey,
      this.#nextSeq,
      this.#bottles.values(),
      this.#chimes.values(),
      this.#ops,
    );
  }

  /**
   * Atomically validates and replaces state from `raw`. Invalid snapshots return `false` and emit
   * `obs.event('artifacts.store.rejected', ...)` without mutating live state.
   */
  importSnapshot(
    raw: unknown,
    circumferenceM: number,
    spec?: Pick<RingSpec, 'circumferenceM'> &
      Partial<Pick<RingSpec, 'widthM' | 'ends' | 'bands' | 'generator'>>,
  ): boolean {
    const parsed = parseArtifactSnapshot(this.ringKey, raw, circumferenceM, spec);
    if (!parsed) return false;
    this.#bottles.clear();
    this.#drifting.clear();
    this.#chimes.clear();
    for (const [id, rec] of parsed.bottles) this.#bottles.set(id, rec);
    for (const [id, rec] of parsed.drifting) this.#drifting.set(id, rec);
    for (const [id, rec] of parsed.chimes) this.#chimes.set(id, rec);
    this.#ops.length = 0;
    for (let i = 0; i < parsed.ops.length; i++) this.#ops.push(parsed.ops[i] as ArtifactOp);
    this.#nextSeq = parsed.nextSeq;
    this.#dirty = false;
    this.#visCache.dirty = true;
    this.#chimeCache.dirty = true;
    return true;
  }

  /** Re-anchors saved timestamps on cross-epoch (`free` <-> `real`) load; no-op within same epoch. */
  reanchorTimestamps(clock: Clock): number {
    const shiftS = reanchorArtifactEntries(
      clock,
      this.#bottles,
      this.#drifting,
      this.#chimes,
      this.#ops,
    );
    if (shiftS !== 0) {
      this.#dirty = true;
      this.#visCache.dirty = true;
      this.#chimeCache.dirty = true;
    }
    return shiftS;
  }

  /** Deterministically replays validated `ArtifactOp`s into a fresh log without live obs pollution. */
  static replay(
    ringKey: RingKey,
    ops: readonly ArtifactOp[],
    circumferenceM: number,
  ): RingArtifactLog {
    const log = new RingArtifactLog(ringKey);
    log.#nextSeq = replayOpsIntoState(
      ops,
      circumferenceM,
      {
        bottles: log.#bottles,
        drifting: log.#drifting,
        chimes: log.#chimes,
        ops: log.#ops,
      },
      log.#nextSeq,
    );
    return log;
  }
}

/** Replays a sequence of `ArtifactOp`s deterministically into a fresh `RingArtifactLog`. */
export function replayArtifactOps(
  ringKey: RingKey,
  ops: readonly ArtifactOp[],
  circumferenceM: number,
): RingArtifactLog {
  return RingArtifactLog.replay(ringKey, ops, circumferenceM);
}
