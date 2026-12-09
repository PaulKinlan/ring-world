// Fail-safe private per-ring modular building structure store (`?flags=building`, #1382).
import {
  BUILDING_MAX_PARTS,
  BUILDING_PART_KIND_ID,
  BUILDING_PART_KINDS,
  type BuildingPartKind,
  type BuildingPartRecord,
} from './types.ts';

export interface BuildingRingSave {
  readonly version: 1;
  readonly ringKey: string;
  readonly parts: readonly BuildingPartRecord[];
}

export interface BuildingStore {
  load(ringKey: string): BuildingRingSave;
  save(record: BuildingRingSave): void;
}

const VALID_KINDS = new Set<string>(BUILDING_PART_KINDS);
const STORAGE_PREFIX = 'arcward:building:';

export function emptyBuildingSave(ringKey: string): BuildingRingSave {
  return { version: 1, ringKey, parts: [] };
}

function finiteOr(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function sanitizePart(raw: unknown): BuildingPartRecord | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.kind !== 'string' || !VALID_KINDS.has(r.kind)) return null;
  if (!r.pos || typeof r.pos !== 'object' || Array.isArray(r.pos)) return null;
  const p = r.pos as Record<string, unknown>;
  const ts0 = finiteOr(p.ts0, Number.NaN);
  const s = finiteOr(p.s, Number.NaN);
  const u = finiteOr(p.u, Number.NaN);
  const h = finiteOr(p.h, Number.NaN);
  if (!Number.isFinite(ts0 + s + u + h) || Math.abs(ts0) > Number.MAX_SAFE_INTEGER) return null;

  const kind = r.kind as BuildingPartKind;
  const parsedId =
    typeof r.id === 'number' && Number.isFinite(r.id) && r.id > 0
      ? Math.trunc(r.id)
      : typeof r.id === 'string' && r.id.startsWith('bld:')
        ? Number.parseInt(r.id.slice(4), 10)
        : 0;
  const validId =
    Number.isSafeInteger(parsedId) && parsedId > 0 && parsedId < Number.MAX_SAFE_INTEGER
      ? parsedId
      : 0;

  return {
    id: validId,
    kind,
    kindId: BUILDING_PART_KIND_ID[kind],
    pos: { ts0, s, u, h },
    yawRad: finiteOr(r.yawRad, 0),
    scaleX: Math.max(0.25, Math.min(8, finiteOr(r.scaleX, 1))),
    scaleY: Math.max(0.25, Math.min(8, finiteOr(r.scaleY, 1))),
    scaleZ: Math.max(0.25, Math.min(8, finiteOr(r.scaleZ, 1))),
    enclosed: r.enclosed === true,
    patina: Math.max(0, Math.min(1, finiteOr(r.patina, 0))),
    seed: finiteOr(r.seed, 1) >>> 0 || 1,
    createdTick: Math.max(0, Math.trunc(finiteOr(r.createdTick, 0))),
  };
}

function normalizeRingKey(ringKey: unknown): string {
  return typeof ringKey === 'string' ? ringKey.slice(0, 256) : '';
}

export function sanitizeBuildingRecord(raw: unknown, ringKey: string): BuildingRingSave {
  const safeKey = normalizeRingKey(ringKey);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return emptyBuildingSave(safeKey);
  const rec = raw as Record<string, unknown>;
  if (rec.version !== 1 || !Array.isArray(rec.parts)) return emptyBuildingSave(safeKey);

  const parts: BuildingPartRecord[] = [];
  const usedIds = new Set<number>();
  let nextId = 1;
  for (let i = 0; i < rec.parts.length && parts.length < BUILDING_MAX_PARTS; i++) {
    const clean = sanitizePart(rec.parts[i]);
    if (!clean) continue;
    let id = clean.id;
    if (id <= 0 || usedIds.has(id)) {
      while (usedIds.has(nextId)) nextId++;
      id = nextId++;
    }
    usedIds.add(id);
    parts.push(id === clean.id ? clean : { ...clean, id });
  }
  return { version: 1, ringKey: safeKey, parts };
}

/** Deterministic in-memory building store for unit tests and non-storage environments. */
export function createMemoryBuildingStore(): BuildingStore {
  const map = new Map<string, BuildingRingSave>();
  return {
    load(ringKey) {
      const safeKey = normalizeRingKey(ringKey);
      const hit = map.get(safeKey);
      return hit ? sanitizeBuildingRecord(hit, safeKey) : emptyBuildingSave(safeKey);
    },
    save(record) {
      if (!record || typeof record !== 'object') return;
      const safeKey = normalizeRingKey(record.ringKey);
      if (!safeKey) return;
      map.set(safeKey, sanitizeBuildingRecord(record, safeKey));
    },
  };
}

/** Browser `localStorage`-backed building store with quota/privacy resilience. */
export function createBrowserBuildingStore(storage?: Storage | null): BuildingStore {
  const mem = createMemoryBuildingStore();
  let backing: Storage | null = storage ?? null;
  if (!backing && typeof window !== 'undefined') {
    try {
      backing = window.localStorage;
    } catch {
      backing = null;
    }
  }
  if (!backing) return mem;

  return {
    load(ringKey) {
      const safeKey = normalizeRingKey(ringKey);
      if (!safeKey) return emptyBuildingSave('');
      try {
        const raw = backing?.getItem(`${STORAGE_PREFIX}${safeKey}`);
        if (!raw) return mem.load(safeKey);
        return sanitizeBuildingRecord(JSON.parse(raw), safeKey);
      } catch {
        return mem.load(safeKey);
      }
    },
    save(record) {
      if (!record || typeof record !== 'object') return;
      const safeKey = normalizeRingKey(record.ringKey);
      if (!safeKey) return;
      const clean = sanitizeBuildingRecord(record, safeKey);
      mem.save(clean);
      try {
        backing?.setItem(`${STORAGE_PREFIX}${safeKey}`, JSON.stringify(clean));
      } catch {
        // Ignore quota / private browsing errors cleanly.
      }
    },
  };
}
