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
  if (rec.version !== 1) return emptyLoreProgress(safeKey);

  const sightings: Record<string, number> = {};
  if (rec.sightings && typeof rec.sightings === 'object' && !Array.isArray(rec.sightings)) {
    for (const [k, v] of Object.entries(rec.sightings as Record<string, unknown>)) {
      if (VALID_CONCEPTS.has(k) && typeof v === 'number' && Number.isFinite(v) && v > 0) {
        sightings[k] = Math.min(1000, Math.floor(v));
      }
    }
  }

  const decodedSet = new Set<LoreConceptId>();
  if (Array.isArray(rec.decoded)) {
    for (const c of rec.decoded) {
      if (typeof c === 'string' && VALID_CONCEPTS.has(c)) {
        decodedSet.add(c as LoreConceptId);
      }
    }
  }

  const sitesSet = new Set<string>();
  if (Array.isArray(rec.studiedSites)) {
    for (const id of rec.studiedSites) {
      if (typeof id === 'string' && id.length > 0 && id.length <= 128) {
        sitesSet.add(id);
      }
    }
  }

  return {
    version: 1,
    ringKey: safeKey,
    sightings,
    decoded: Array.from(decodedSet).sort(),
    studiedSites: Array.from(sitesSet).slice(0, 256),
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
        typeof record.ringKey !== 'string'
      ) {
        return;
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
        if (!raw) return mem.load(safeKey);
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
