// Deterministic per-ring Expedition Field Journal log with seam-safe proximity queries,
// province odometer, builder-script decoding progression, and atomic snapshot validation
// (docs/tasks/field-journal.md, #1109). Zero `Date.now()` calls.
import { deltaPosS, type RingKey, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { computeSimTimestampShiftS, shiftSimTimestamp } from '../clock/timestamp-bridge.ts';
import type { Clock } from '../core/types.ts';
import {
  isValidJournalBuilderGlyph,
  isValidJournalEntryKind,
  sanitizeJournalSectorCode,
  sanitizeJournalTags,
} from './catalog.ts';
import { normaliseJournalPosSafe } from './option-b.ts';
import {
  FIELD_JOURNAL_SNAPSHOT_VERSION,
  type FieldJournalEntry,
  type FieldJournalQuery,
  type FieldJournalQueryResult,
  type FieldJournalSnapshot,
  type FieldJournalSummary,
  JOURNAL_AUTHOR_LOCAL,
  JOURNAL_BUILDER_GLYPHS,
  JOURNAL_ENTRY_KINDS,
  JOURNAL_GLYPH_DECODE_THRESHOLD,
  JOURNAL_MAX_COORD_M,
  type JournalBuilderGlyph,
  type JournalEntryKind,
  type JournalFieldTag,
  MAX_JOURNAL_ENTRIES_PER_RING,
  MAX_VISITED_PROVINCES_PER_RING,
  type RecordJournalEntryOutcome,
  type RecordJournalEntryRequest,
} from './types.ts';

function isFinitePos(pos: unknown): pos is RingPos {
  if (!pos || typeof pos !== 'object') return false;
  const p = pos as Partial<RingPos>;
  if (
    typeof p.ts0 !== 'number' ||
    typeof p.s !== 'number' ||
    typeof p.u !== 'number' ||
    typeof p.h !== 'number'
  ) {
    return false;
  }
  if (
    !Number.isSafeInteger(p.ts0) ||
    !Number.isFinite(p.s) ||
    !Number.isFinite(p.u) ||
    !Number.isFinite(p.h)
  ) {
    return false;
  }
  return (
    Math.abs(p.ts0 * TILE_BASE_M + p.s) <= JOURNAL_MAX_COORD_M &&
    Math.abs(p.u) <= JOURNAL_MAX_COORD_M &&
    Math.abs(p.h) <= JOURNAL_MAX_COORD_M
  );
}

function clampFinite(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function sanitizeProvinceId(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < 0) return -1;
  return raw;
}

const FORBIDDEN_AUTHORS = new Set(['__proto__', 'constructor', 'prototype']);

function sanitizeAuthor(raw: unknown): string {
  if (typeof raw !== 'string') return JOURNAL_AUTHOR_LOCAL;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 32) return JOURNAL_AUTHOR_LOCAL;
  if (FORBIDDEN_AUTHORS.has(trimmed.toLowerCase())) return JOURNAL_AUTHOR_LOCAL;
  return /^[a-z0-9_-]+$/i.test(trimmed) ? trimmed : JOURNAL_AUTHOR_LOCAL;
}

function hasControlChars(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function isValidEntryId(id: unknown): id is string {
  return (
    typeof id === 'string' &&
    id.length > 0 &&
    id.length <= 64 &&
    id !== '__proto__' &&
    id !== 'constructor' &&
    id !== 'prototype' &&
    !hasControlChars(id)
  );
}

function isValidJournalSeq(seq: unknown): seq is number {
  return (
    typeof seq === 'number' &&
    Number.isSafeInteger(seq) &&
    seq >= 1 &&
    seq < Number.MAX_SAFE_INTEGER - 1
  );
}

function cloneEntry(e: FieldJournalEntry): FieldJournalEntry {
  return {
    ...e,
    pos: { ts0: e.pos.ts0, s: e.pos.s, u: e.pos.u, h: e.pos.h },
    tags: [...e.tags],
  };
}

function clonePos(pos: RingPos, circumferenceM?: number): RingPos {
  if (circumferenceM !== undefined && Number.isFinite(circumferenceM) && circumferenceM > 0) {
    const norm = normaliseJournalPosSafe(pos, circumferenceM);
    if (isFinitePos(norm)) return norm;
  }
  return { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h };
}

function fnv1a32(str: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

function makeEntryId(ringKey: RingKey, seq: number, kind: JournalEntryKind): string {
  return `j-${kind.slice(0, 3)}-${seq}-${fnv1a32(`${ringKey}|${seq}|${kind}`)}`;
}

function distanceBetween(a: RingPos, b: RingPos, circumferenceM: number | undefined): number {
  const ds =
    circumferenceM !== undefined && Number.isFinite(circumferenceM) && circumferenceM > 0
      ? deltaPosS(a, b, circumferenceM)
      : (b.ts0 - a.ts0) * TILE_BASE_M + (b.s - a.s);
  const du = b.u - a.u;
  const dh = b.h - a.h;
  const d = Math.hypot(ds, du, dh);
  return Number.isFinite(d) ? d : Number.POSITIVE_INFINITY;
}

/** Deterministic per-ring Expedition Field Journal log. */
export class FieldJournalLog {
  readonly ringKey: RingKey;
  readonly #circumferenceM: number | undefined;
  #nextSeq = 1;
  #distanceTraveledM = 0;
  readonly #visitedProvinces = new Set<number>();
  readonly #entries: FieldJournalEntry[] = [];
  readonly #byId = new Map<string, FieldJournalEntry>();

  constructor(ringKey: RingKey, circumferenceM?: number) {
    this.ringKey = ringKey;
    this.#circumferenceM =
      circumferenceM !== undefined && Number.isFinite(circumferenceM) && circumferenceM > 0
        ? circumferenceM
        : undefined;
  }

  get size(): number {
    return this.#entries.length;
  }

  get nextSeq(): number {
    return this.#nextSeq;
  }

  get distanceTraveledM(): number {
    return this.#distanceTraveledM;
  }

  get(id: string): FieldJournalEntry | undefined {
    const rec = this.#byId.get(id);
    return rec ? cloneEntry(rec) : undefined;
  }

  list(): readonly FieldJournalEntry[] {
    return this.#entries.map(cloneEntry);
  }

  hasVisitedProvince(provinceId: number): boolean {
    return this.#visitedProvinces.has(provinceId);
  }

  /** Accumulates finite non-negative travel distance onto the ring odometer. */
  addTravelDistanceM(deltaM: number): number {
    if (!Number.isFinite(deltaM) || deltaM <= 0) return this.#distanceTraveledM;
    const next = this.#distanceTraveledM + deltaM;
    if (Number.isFinite(next) && next <= JOURNAL_MAX_COORD_M) {
      this.#distanceTraveledM = next;
    }
    return this.#distanceTraveledM;
  }

  /** Records a structured entry; evicts oldest unpinned entry if at capacity. */
  recordEntry(req: RecordJournalEntryRequest): RecordJournalEntryOutcome {
    if (!req || typeof req !== 'object' || !isValidJournalEntryKind(req.kind)) {
      return { ok: false, reason: 'invalid-kind' };
    }
    if (!isFinitePos(req.pos)) {
      return { ok: false, reason: 'invalid-pos' };
    }
    if (typeof req.simTimeS !== 'number' || !Number.isFinite(req.simTimeS) || req.simTimeS < 0) {
      return { ok: false, reason: 'invalid-time' };
    }

    let evictedId: string | null = null;
    if (this.#entries.length >= MAX_JOURNAL_ENTRIES_PER_RING) {
      const evictIdx = this.#entries.findIndex((e) => !e.pinned);
      if (evictIdx < 0) {
        return { ok: false, reason: 'ring-full-pinned' };
      }
      const evicted = this.#entries.splice(evictIdx, 1)[0];
      if (evicted) {
        this.#byId.delete(evicted.id);
        evictedId = evicted.id;
      }
    }

    if (this.#nextSeq >= Number.MAX_SAFE_INTEGER) {
      throw new RangeError('field-journal sequence space exhausted');
    }
    const seq = this.#nextSeq++;
    const pos = clonePos(req.pos, this.#circumferenceM);
    const provinceId = sanitizeProvinceId(req.provinceId);
    if (provinceId >= 0 && this.#visitedProvinces.size < MAX_VISITED_PROVINCES_PER_RING) {
      this.#visitedProvinces.add(provinceId);
    }

    const entry: FieldJournalEntry = {
      id: makeEntryId(this.ringKey, seq, req.kind),
      seq,
      kind: req.kind,
      pos,
      yawRad: clampFinite(req.yawRad, -Math.PI * 4, Math.PI * 4, 0),
      pitchRad: clampFinite(req.pitchRad, -Math.PI / 2, Math.PI / 2, 0),
      provinceId,
      sectorCode: sanitizeJournalSectorCode(req.sectorCode),
      elevationM: clampFinite(
        req.elevationM ?? pos.h,
        -JOURNAL_MAX_COORD_M,
        JOURNAL_MAX_COORD_M,
        pos.h,
      ),
      distanceM: clampFinite(req.distanceM ?? 0, 0, JOURNAL_MAX_COORD_M, 0),
      tags: sanitizeJournalTags(req.tags),
      glyph: isValidJournalBuilderGlyph(req.glyph) ? req.glyph : null,
      starHeightFrac: clampFinite(req.starHeightFrac ?? 0, -1, 1, 0),
      simTimeS: req.simTimeS,
      pinned: Boolean(req.pinned),
      author: sanitizeAuthor(req.author),
    };

    this.#entries.push(entry);
    this.#byId.set(entry.id, entry);
    return { ok: true, entry: cloneEntry(entry), evictedId };
  }

  /**
   * Records a province discovery entry the first time `provinceId` is visited on this ring.
   * Returns `null` if the province was already logged.
   */
  recordProvinceVisit(
    provinceId: number,
    pos: RingPos,
    simTimeS: number,
    extra?: Omit<RecordJournalEntryRequest, 'kind' | 'provinceId' | 'pos' | 'simTimeS'>,
  ): RecordJournalEntryOutcome | null {
    const cleanId = sanitizeProvinceId(provinceId);
    if (cleanId < 0 || this.#visitedProvinces.has(cleanId)) return null;
    return this.recordEntry({
      ...extra,
      kind: 'province',
      provinceId: cleanId,
      pos,
      simTimeS,
    });
  }

  /** Toggles pinned protection on an existing entry. */
  togglePinned(id: string): FieldJournalEntry | null {
    const idx = this.#entries.findIndex((e) => e.id === id);
    if (idx < 0) return null;
    const prev = this.#entries[idx];
    if (!prev) return null;
    const updated: FieldJournalEntry = { ...prev, pinned: !prev.pinned };
    this.#entries[idx] = updated;
    this.#byId.set(id, updated);
    return cloneEntry(updated);
  }

  /** Replaces closed expedition tags on an existing entry. */
  setEntryTags(id: string, tags: readonly JournalFieldTag[]): FieldJournalEntry | null {
    const idx = this.#entries.findIndex((e) => e.id === id);
    if (idx < 0) return null;
    const prev = this.#entries[idx];
    if (!prev) return null;
    const updated: FieldJournalEntry = { ...prev, tags: sanitizeJournalTags(tags) };
    this.#entries[idx] = updated;
    this.#byId.set(id, updated);
    return cloneEntry(updated);
  }

  /** Removes an entry by ID. */
  removeEntry(id: string): boolean {
    const idx = this.#entries.findIndex((e) => e.id === id);
    if (idx < 0) return false;
    this.#entries.splice(idx, 1);
    this.#byId.delete(id);
    return true;
  }

  /** Queries entries with deterministic filtering and `newest` or seam-safe `nearest` ordering. */
  queryEntries(
    filter: FieldJournalQuery | null = {},
    spec?: Pick<RingSpec, 'circumferenceM'> | null,
    origin?: RingPos | null,
  ): readonly FieldJournalQueryResult[] {
    const safeFilter: FieldJournalQuery = filter && typeof filter === 'object' ? filter : {};
    const specC = spec?.circumferenceM;
    const circ =
      specC !== undefined && Number.isFinite(specC) && specC > 0 ? specC : this.#circumferenceM;
    const hasOrigin = origin !== undefined && origin !== null && isFinitePos(origin);
    const maxDistM =
      typeof safeFilter.maxDistM === 'number' &&
      Number.isFinite(safeFilter.maxDistM) &&
      safeFilter.maxDistM >= 0
        ? safeFilter.maxDistM
        : null;

    const results: FieldJournalQueryResult[] = [];
    for (const entry of this.#entries) {
      if (safeFilter.kind !== undefined && entry.kind !== safeFilter.kind) continue;
      if (safeFilter.provinceId !== undefined && entry.provinceId !== safeFilter.provinceId)
        continue;
      if (safeFilter.pinnedOnly && !entry.pinned) continue;
      if (safeFilter.tag !== undefined && !entry.tags.includes(safeFilter.tag)) continue;
      if (safeFilter.glyph !== undefined && entry.glyph !== safeFilter.glyph) continue;

      const dist = hasOrigin ? distanceBetween(origin, entry.pos, circ) : 0;
      if (maxDistM !== null && hasOrigin && dist > maxDistM) continue;
      results.push({ entry: cloneEntry(entry), distanceM: dist });
    }

    if (safeFilter.sort === 'nearest' && hasOrigin) {
      results.sort((a, b) => {
        if (a.distanceM !== b.distanceM) return a.distanceM - b.distanceM;
        return b.entry.seq - a.entry.seq;
      });
    } else {
      results.sort((a, b) => b.entry.seq - a.entry.seq);
    }

    if (
      typeof safeFilter.limit === 'number' &&
      Number.isSafeInteger(safeFilter.limit) &&
      safeFilter.limit >= 0
    ) {
      return results.slice(0, safeFilter.limit);
    }
    return results;
  }

  /** Computes aggregate counts, province progress, and builders'-script decoding status. */
  summary(): FieldJournalSummary {
    const countsByKind: Record<JournalEntryKind, number> = {
      province: 0,
      survey: 0,
      postcard: 0,
      landmark: 0,
      cairn: 0,
      artifact: 0,
      marking: 0,
      lap: 0,
      journey: 0,
    };
    const glyphSightings: Record<JournalBuilderGlyph, number> = {
      water: 0,
      station: 0,
      passage: 0,
      plates: 0,
      foundation: 0,
      shelter: 0,
      danger: 0,
      star: 0,
    };

    let pinnedCount = 0;
    for (const entry of this.#entries) {
      countsByKind[entry.kind] += 1;
      if (entry.pinned) pinnedCount += 1;
      if (entry.glyph !== null) glyphSightings[entry.glyph] += 1;
    }

    let decodedGlyphCount = 0;
    for (const g of JOURNAL_BUILDER_GLYPHS) {
      if (glyphSightings[g] >= JOURNAL_GLYPH_DECODE_THRESHOLD) decodedGlyphCount += 1;
    }

    const visitedProvinces = [...this.#visitedProvinces].sort((a, b) => a - b);
    return {
      ringKey: this.ringKey,
      totalEntries: this.#entries.length,
      pinnedCount,
      visitedProvinceCount: visitedProvinces.length,
      visitedProvinces,
      countsByKind,
      glyphSightings,
      decodedGlyphCount,
      distanceTraveledM: this.#distanceTraveledM,
    };
  }

  /** Serialises a plain-data versioned snapshot safe for `structuredClone` and JSON. */
  exportSnapshot(): FieldJournalSnapshot {
    return {
      version: FIELD_JOURNAL_SNAPSHOT_VERSION,
      ringKey: this.ringKey,
      nextSeq: this.#nextSeq,
      distanceTraveledM: this.#distanceTraveledM,
      visitedProvinces: [...this.#visitedProvinces].sort((a, b) => a - b),
      entries: this.#entries.map(cloneEntry),
    };
  }

  /**
   * Atomically validates and replaces this log from an untrusted snapshot.
   * Returns `false` without mutating live state on any schema, ringKey, or coordinate violation.
   */
  importSnapshot(raw: unknown): boolean {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
    if (
      !Object.hasOwn(raw, 'version') ||
      !Object.hasOwn(raw, 'ringKey') ||
      !Object.hasOwn(raw, 'nextSeq') ||
      !Object.hasOwn(raw, 'distanceTraveledM') ||
      !Object.hasOwn(raw, 'visitedProvinces') ||
      !Object.hasOwn(raw, 'entries')
    ) {
      return false;
    }
    const snap = raw as Partial<FieldJournalSnapshot>;
    if (snap.version !== FIELD_JOURNAL_SNAPSHOT_VERSION) return false;
    if (snap.ringKey !== this.ringKey) return false;
    if (
      typeof snap.nextSeq !== 'number' ||
      !Number.isSafeInteger(snap.nextSeq) ||
      snap.nextSeq < 1 ||
      snap.nextSeq >= Number.MAX_SAFE_INTEGER
    ) {
      return false;
    }
    if (
      typeof snap.distanceTraveledM !== 'number' ||
      !Number.isFinite(snap.distanceTraveledM) ||
      snap.distanceTraveledM < 0 ||
      snap.distanceTraveledM > JOURNAL_MAX_COORD_M
    ) {
      return false;
    }
    if (
      !Array.isArray(snap.visitedProvinces) ||
      snap.visitedProvinces.length > MAX_VISITED_PROVINCES_PER_RING
    ) {
      return false;
    }
    if (!Array.isArray(snap.entries) || snap.entries.length > MAX_JOURNAL_ENTRIES_PER_RING) {
      return false;
    }

    const nextProvinces = new Set<number>();
    for (const p of snap.visitedProvinces) {
      if (typeof p !== 'number' || !Number.isSafeInteger(p) || p < 0) return false;
      nextProvinces.add(p);
    }

    const nextEntries: FieldJournalEntry[] = [];
    const nextById = new Map<string, FieldJournalEntry>();
    let maxSeenSeq = 0;

    for (const item of snap.entries) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
      if (
        !Object.hasOwn(item, 'id') ||
        !Object.hasOwn(item, 'seq') ||
        !Object.hasOwn(item, 'kind') ||
        !Object.hasOwn(item, 'pos') ||
        !Object.hasOwn(item, 'simTimeS') ||
        !Object.hasOwn(item, 'pinned')
      ) {
        return false;
      }
      const e = item as Partial<FieldJournalEntry>;
      if (!isValidEntryId(e.id)) return false;
      if (nextById.has(e.id)) return false;
      if (!isValidJournalSeq(e.seq)) {
        return false;
      }
      if (!isValidJournalEntryKind(e.kind)) return false;
      if (!isFinitePos(e.pos)) return false;
      if (typeof e.simTimeS !== 'number' || !Number.isFinite(e.simTimeS) || e.simTimeS < 0) {
        return false;
      }
      if (typeof e.pinned !== 'boolean') return false;
      if (e.glyph !== null && e.glyph !== undefined && !isValidJournalBuilderGlyph(e.glyph)) {
        return false;
      }
      if (e.tags !== undefined && (!Array.isArray(e.tags) || e.tags.length > 64)) return false;
      if (Array.isArray(e.tags)) {
        for (const t of e.tags) {
          if (typeof t !== 'string') return false;
        }
      }

      const provinceId = sanitizeProvinceId(e.provinceId);
      if (provinceId >= 0 && nextProvinces.size < MAX_VISITED_PROVINCES_PER_RING) {
        nextProvinces.add(provinceId);
      }

      const pos = clonePos(e.pos, this.#circumferenceM);
      const clean: FieldJournalEntry = {
        id: e.id,
        seq: e.seq,
        kind: e.kind,
        pos,
        yawRad: clampFinite(e.yawRad, -Math.PI * 4, Math.PI * 4, 0),
        pitchRad: clampFinite(e.pitchRad, -Math.PI / 2, Math.PI / 2, 0),
        provinceId,
        sectorCode: sanitizeJournalSectorCode(e.sectorCode),
        elevationM: clampFinite(
          e.elevationM ?? pos.h,
          -JOURNAL_MAX_COORD_M,
          JOURNAL_MAX_COORD_M,
          pos.h,
        ),
        distanceM: clampFinite(e.distanceM ?? 0, 0, JOURNAL_MAX_COORD_M, 0),
        tags: sanitizeJournalTags(e.tags ?? []),
        glyph: isValidJournalBuilderGlyph(e.glyph) ? e.glyph : null,
        starHeightFrac: clampFinite(e.starHeightFrac ?? 0, -1, 1, 0),
        simTimeS: e.simTimeS,
        pinned: Boolean(e.pinned),
        author: sanitizeAuthor(e.author),
      };

      if (clean.seq > maxSeenSeq) maxSeenSeq = clean.seq;
      nextEntries.push(clean);
      nextById.set(clean.id, clean);
    }

    nextEntries.sort((a, b) => a.seq - b.seq);
    this.#entries.length = 0;
    this.#byId.clear();
    this.#visitedProvinces.clear();
    for (const p of nextProvinces) this.#visitedProvinces.add(p);
    for (const e of nextEntries) {
      this.#entries.push(e);
      this.#byId.set(e.id, e);
    }
    this.#nextSeq = Math.max(snap.nextSeq, maxSeenSeq + 1);
    this.#distanceTraveledM = snap.distanceTraveledM;
    return true;
  }

  /** Re-anchors saved timestamps on cross-epoch (`free` <-> `real`) load; no-op within same epoch. */
  reanchorTimestamps(clock: Clock): number {
    if (this.#entries.length === 0) return 0;
    const shiftS = computeSimTimestampShiftS(
      this.#entries.map((e) => e.simTimeS),
      clock,
    );
    if (shiftS === 0) return 0;
    for (let i = 0; i < this.#entries.length; i++) {
      const prev = this.#entries[i] as FieldJournalEntry;
      const next: FieldJournalEntry = {
        ...prev,
        simTimeS: shiftSimTimestamp(prev.simTimeS, shiftS),
      };
      this.#entries[i] = next;
      this.#byId.set(next.id, next);
    }
    return shiftS;
  }
}

export { JOURNAL_ENTRY_KINDS };
