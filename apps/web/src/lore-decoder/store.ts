// Private per-ring concept vocabulary & sighting store for `?flags=lore-decoder` (#1353).
import type { RingPos } from '@arcward/core';
import { LORE_CONCEPT_IDS, type LoreConceptId } from '@arcward/worldgen';
import { type LoreExpeditionRecord, sanitizeExpeditionRecord } from './expedition-progress.ts';
import type { LoreJourneyClueSummary } from './types.ts';

export type LoreJourneyClueRecord = LoreJourneyClueSummary;

export interface LoreProgressRecord {
  readonly version: 1;
  readonly ringKey: string;
  readonly sightings: Record<string, number>;
  readonly decoded: LoreConceptId[];
  readonly studiedSites: string[];
  readonly journeyClue?: LoreJourneyClueRecord | null;
  readonly visitedTargetIds?: readonly string[];
  readonly visitedTargets?: readonly RingPos[];
  /** The current three-site expedition on this ring (#5985). */
  readonly expedition?: LoreExpeditionRecord | null;
}

export const MAX_LORE_VISITED_TARGETS = 16;

export interface LoreDecoderStore {
  load(ringKey: string): LoreProgressRecord;
  save(record: LoreProgressRecord): void;
}

const VALID_CONCEPTS = new Set<string>(LORE_CONCEPT_IDS);
const STORAGE_PREFIX = 'arcward:lore-decoder:';

/** Maximum serialized `localStorage` byte size accepted before `JSON.parse`. */
export const MAX_LORE_STORE_BYTES = 65_536;

/** Maximum distinct rings retained in the in-memory fallback store. */
export const MAX_LORE_MEMORY_RINGS = 64;

/** Maximum studied site IDs retained per ring. */
export const MAX_LORE_STUDIED_SITES = 256;

const SHARED_LORE_ENCODER = new TextEncoder();

function exceedsLoreStoreBytes(raw: string): boolean {
  if (raw.length > MAX_LORE_STORE_BYTES) return true;
  if (raw.length * 3 <= MAX_LORE_STORE_BYTES) return false;
  return SHARED_LORE_ENCODER.encode(raw).byteLength > MAX_LORE_STORE_BYTES;
}

function sanitizeSiteId(raw: unknown): string {
  if (typeof raw !== 'string' || raw.length === 0) return '';
  let out = '';
  for (let i = 0; i < raw.length && out.length < 128; i++) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) continue;
    out += raw[i] ?? '';
  }
  return out.trim();
}

function sanitizeRingPos(raw: unknown): RingPos | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const ts0 = Object.hasOwn(rec, 'ts0') ? rec.ts0 : undefined;
  const s = Object.hasOwn(rec, 's') ? rec.s : undefined;
  const u = Object.hasOwn(rec, 'u') ? rec.u : undefined;
  const h = Object.hasOwn(rec, 'h') ? rec.h : undefined;
  if (
    typeof ts0 !== 'number' ||
    !Number.isFinite(ts0) ||
    typeof s !== 'number' ||
    !Number.isFinite(s) ||
    typeof u !== 'number' ||
    !Number.isFinite(u) ||
    typeof h !== 'number' ||
    !Number.isFinite(h)
  ) {
    return null;
  }
  return { ts0, s, u, h };
}

function sanitizeSafeText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  let out = '';
  for (let i = 0; i < raw.length && out.length < maxLen; i++) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) out += ' ';
    else out += raw[i] ?? '';
  }
  return out.replace(/\s+/g, ' ').trim();
}

function sanitizeRelativeHref(raw: unknown): string {
  const clean = sanitizeSafeText(raw, 256);
  if (!clean.startsWith('/') || clean.startsWith('//') || clean.startsWith('/\\')) return '/';
  return clean;
}

function sanitizeJourneyClue(raw: unknown, expectedRingKey: string): LoreJourneyClueRecord | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const clueId = sanitizeSiteId(Object.hasOwn(rec, 'clueId') ? rec.clueId : undefined);
  const targetSiteId = sanitizeSiteId(
    Object.hasOwn(rec, 'targetSiteId') ? rec.targetSiteId : undefined,
  );
  const anchorSiteId = sanitizeSiteId(
    Object.hasOwn(rec, 'anchorSiteId') ? rec.anchorSiteId : undefined,
  );
  const ringKeyVal = sanitizeSafeText(Object.hasOwn(rec, 'ringKey') ? rec.ringKey : undefined, 128);
  const targetPos = sanitizeRingPos(Object.hasOwn(rec, 'targetPos') ? rec.targetPos : undefined);
  const anchorPos = sanitizeRingPos(Object.hasOwn(rec, 'anchorPos') ? rec.anchorPos : undefined);
  const distanceRaw = Object.hasOwn(rec, 'distanceM') ? rec.distanceM : undefined;
  const statusRaw = Object.hasOwn(rec, 'status') ? rec.status : undefined;
  if (
    !clueId ||
    !targetSiteId ||
    !targetPos ||
    !anchorPos ||
    typeof distanceRaw !== 'number' ||
    !Number.isFinite(distanceRaw) ||
    distanceRaw < 0 ||
    (ringKeyVal && ringKeyVal !== expectedRingKey)
  ) {
    return null;
  }
  return {
    clueId,
    ringKey: expectedRingKey,
    anchorSiteId: anchorSiteId || 'site:0',
    targetSiteId,
    targetKind:
      sanitizeSafeText(Object.hasOwn(rec, 'targetKind') ? rec.targetKind : '', 32) || 'monolith',
    targetLabel:
      sanitizeSafeText(Object.hasOwn(rec, 'targetLabel') ? rec.targetLabel : '', 64) ||
      'sister site',
    targetPos,
    anchorPos,
    bearing: sanitizeSafeText(Object.hasOwn(rec, 'bearing') ? rec.bearing : '', 24) || 'spinward',
    distanceM: Math.round(distanceRaw),
    clueText:
      sanitizeSafeText(Object.hasOwn(rec, 'clueText') ? rec.clueText : '', 240) ||
      'Builder clue recorded.',
    historyFact: sanitizeSafeText(Object.hasOwn(rec, 'historyFact') ? rec.historyFact : '', 180),
    returnHref: sanitizeRelativeHref(Object.hasOwn(rec, 'returnHref') ? rec.returnHref : '/'),
    status: statusRaw === 'discovered' ? 'discovered' : 'active',
    journalRecorded: (Object.hasOwn(rec, 'journalRecorded') ? rec.journalRecorded : false) === true,
  };
}

export function emptyLoreProgress(ringKey: string): LoreProgressRecord {
  return {
    version: 1,
    ringKey,
    sightings: {},
    decoded: [],
    studiedSites: [],
  };
}

export function sanitizeLoreProgress(raw: unknown, ringKey: string): LoreProgressRecord {
  const safeKey = typeof ringKey === 'string' ? ringKey : '';
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return emptyLoreProgress(safeKey);
  const rec = raw as Record<string, unknown>;
  if (!Object.hasOwn(rec, 'version') || rec.version !== 1) return emptyLoreProgress(safeKey);

  const sightings: Record<string, number> = {};
  if (
    Object.hasOwn(rec, 'sightings') &&
    rec.sightings &&
    typeof rec.sightings === 'object' &&
    !Array.isArray(rec.sightings)
  ) {
    for (const [k, v] of Object.entries(rec.sightings as Record<string, unknown>)) {
      if (VALID_CONCEPTS.has(k) && typeof v === 'number' && Number.isFinite(v) && v > 0) {
        sightings[k] = Math.min(1000, Math.floor(v));
      }
    }
  }

  const decodedSet = new Set<LoreConceptId>();
  if (Object.hasOwn(rec, 'decoded') && Array.isArray(rec.decoded)) {
    const lim = Math.min(rec.decoded.length, 512);
    for (let i = 0; i < lim && decodedSet.size < VALID_CONCEPTS.size; i++) {
      const c = rec.decoded[i];
      if (typeof c === 'string' && VALID_CONCEPTS.has(c)) {
        decodedSet.add(c as LoreConceptId);
      }
    }
  }

  const sitesSet = new Set<string>();
  if (Object.hasOwn(rec, 'studiedSites') && Array.isArray(rec.studiedSites)) {
    const lim = Math.min(rec.studiedSites.length, MAX_LORE_STUDIED_SITES * 4);
    for (let i = 0; i < lim && sitesSet.size < MAX_LORE_STUDIED_SITES; i++) {
      const cleanId = sanitizeSiteId(rec.studiedSites[i]);
      if (cleanId.length > 0) {
        sitesSet.add(cleanId);
      }
    }
  }

  const journeyClue = Object.hasOwn(rec, 'journeyClue')
    ? sanitizeJourneyClue(rec.journeyClue, safeKey)
    : null;

  const visitedTargetIdsSet = new Set<string>();
  if (Object.hasOwn(rec, 'visitedTargetIds') && Array.isArray(rec.visitedTargetIds)) {
    const lim = Math.min(rec.visitedTargetIds.length, MAX_LORE_VISITED_TARGETS * 2);
    for (let i = 0; i < lim && visitedTargetIdsSet.size < MAX_LORE_VISITED_TARGETS; i++) {
      const cleanId = sanitizeSiteId(rec.visitedTargetIds[i]);
      if (cleanId) visitedTargetIdsSet.add(cleanId);
    }
  }

  const expedition = Object.hasOwn(rec, 'expedition')
    ? sanitizeExpeditionRecord(rec.expedition)
    : null;

  const visitedTargets: RingPos[] = [];
  if (Object.hasOwn(rec, 'visitedTargets') && Array.isArray(rec.visitedTargets)) {
    const lim = Math.min(rec.visitedTargets.length, MAX_LORE_VISITED_TARGETS * 2);
    for (let i = 0; i < lim && visitedTargets.length < MAX_LORE_VISITED_TARGETS; i++) {
      const p = sanitizeRingPos(rec.visitedTargets[i]);
      if (p) visitedTargets.push(p);
    }
  }

  return {
    version: 1,
    ringKey: safeKey,
    sightings,
    decoded: Array.from(decodedSet).sort(),
    studiedSites: Array.from(sitesSet),
    ...(journeyClue ? { journeyClue } : {}),
    ...(visitedTargetIdsSet.size > 0 ? { visitedTargetIds: Array.from(visitedTargetIdsSet) } : {}),
    ...(visitedTargets.length > 0 ? { visitedTargets } : {}),
    ...(expedition ? { expedition } : {}),
  };
}

/** In-memory store for deterministic unit tests and non-storage environments. */
export function createMemoryLoreStore(): LoreDecoderStore {
  const byKey = new Map<string, LoreProgressRecord>();
  return {
    load(ringKey) {
      const safeKey = typeof ringKey === 'string' ? ringKey : '';
      const hit = byKey.get(safeKey);
      return hit ? sanitizeLoreProgress(hit, safeKey) : emptyLoreProgress(safeKey);
    },
    save(record) {
      if (
        !record ||
        typeof record !== 'object' ||
        Array.isArray(record) ||
        !Object.hasOwn(record, 'ringKey') ||
        typeof record.ringKey !== 'string'
      ) {
        return;
      }
      if (!byKey.has(record.ringKey) && byKey.size >= MAX_LORE_MEMORY_RINGS) {
        const oldest = byKey.keys().next().value;
        if (oldest !== undefined) byKey.delete(oldest);
      }
      byKey.set(record.ringKey, sanitizeLoreProgress(record, record.ringKey));
    },
  };
}

/** Browser `localStorage`-backed store with fail-safe fallback when storage is disabled. */
export function createBrowserLoreStore(storage?: Storage | null): LoreDecoderStore {
  const mem = createMemoryLoreStore();
  let backing: Storage | null = storage ?? null;
  if (storage === undefined && typeof window !== 'undefined') {
    try {
      backing = window.localStorage;
    } catch {
      backing = null;
    }
  }
  if (!backing) return mem;

  return {
    load(ringKey) {
      const safeKey = typeof ringKey === 'string' ? ringKey : '';
      try {
        const raw = backing?.getItem(`${STORAGE_PREFIX}${safeKey}`);
        if (typeof raw !== 'string' || raw.length === 0 || exceedsLoreStoreBytes(raw)) {
          return mem.load(safeKey);
        }
        return sanitizeLoreProgress(JSON.parse(raw), safeKey);
      } catch {
        return mem.load(safeKey);
      }
    },
    save(record) {
      if (
        !record ||
        typeof record !== 'object' ||
        Array.isArray(record) ||
        !Object.hasOwn(record, 'ringKey') ||
        typeof record.ringKey !== 'string'
      ) {
        return;
      }
      const clean = sanitizeLoreProgress(record, record.ringKey);
      mem.save(clean);
      try {
        backing?.setItem(`${STORAGE_PREFIX}${clean.ringKey}`, JSON.stringify(clean));
      } catch {
        // Ignore quota / private mode failures cleanly.
      }
    },
  };
}
