// Private per-ring concept vocabulary & sighting store for `?flags=lore-decoder` (#1353).
import { LORE_CONCEPT_IDS, type LoreConceptId } from '@arcward/worldgen';

export interface LoreProgressRecord {
  readonly version: 1;
  readonly ringKey: string;
  readonly sightings: Record<string, number>;
  readonly decoded: LoreConceptId[];
  readonly studiedSites: string[];
}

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

  return {
    version: 1,
    ringKey: safeKey,
    sightings,
    decoded: Array.from(decodedSet).sort(),
    studiedSites: Array.from(sitesSet),
  };
}

/** In-memory store for deterministic unit tests and non-storage environments. */
export function createMemoryLoreStore(): LoreDecoderStore {
  const byKey = new Map<string, LoreProgressRecord>();
  return {
    load(ringKey) {
      const safeKey = typeof ringKey === 'string' ? ringKey : '';
      const hit = byKey.get(safeKey);
      return hit
        ? {
            version: 1,
            ringKey: safeKey,
            sightings: { ...hit.sightings },
            decoded: [...hit.decoded],
            studiedSites: [...hit.studiedSites],
          }
        : emptyLoreProgress(safeKey);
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
