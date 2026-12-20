// Fail-safe private per-ring modular building structure store (`?flags=building`, #1382).
import { requestPersistentStorageOnce } from '../save-registry/persistence.ts';
import {
  BUILDING_MAX_PARTS,
  BUILDING_PART_KIND_ID,
  BUILDING_PART_KINDS,
  type BuildingPartKind,
  type BuildingPartRecord,
  isValidBuildingMaterial,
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
/** Hard UTF-8 byte cap before `JSON.parse` when loading a ring's private building save. */
export const MAX_BUILDING_SAVE_BYTES = 262_144;

const textEncoder = new TextEncoder();

export function emptyBuildingSave(ringKey: string): BuildingRingSave {
  return { version: 1, ringKey, parts: [] };
}

function finiteOr(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function ownField(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function sanitizePart(raw: unknown): BuildingPartRecord | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const rawKind = ownField(r, 'kind');
  if (typeof rawKind !== 'string' || !VALID_KINDS.has(rawKind)) return null;
  const rawPos = ownField(r, 'pos');
  if (!rawPos || typeof rawPos !== 'object' || Array.isArray(rawPos)) return null;
  const p = rawPos as Record<string, unknown>;
  const ts0 = finiteOr(ownField(p, 'ts0'), Number.NaN);
  const s = finiteOr(ownField(p, 's'), Number.NaN);
  const u = finiteOr(ownField(p, 'u'), Number.NaN);
  const h = finiteOr(ownField(p, 'h'), Number.NaN);
  if (!Number.isFinite(ts0 + s + u + h) || Math.abs(ts0) > Number.MAX_SAFE_INTEGER) return null;

  const kind = rawKind as BuildingPartKind;
  const mat = ownField(r, 'mat');
  if (!isValidBuildingMaterial(kind, mat)) return null;
  const rawId = ownField(r, 'id');
  const parsedId =
    typeof rawId === 'number' && Number.isFinite(rawId) && rawId > 0
      ? Math.trunc(rawId)
      : typeof rawId === 'string' && rawId.startsWith('bld:')
        ? Number.parseInt(rawId.slice(4), 10)
        : 0;
  const validId =
    Number.isSafeInteger(parsedId) && parsedId > 0 && parsedId < Number.MAX_SAFE_INTEGER
      ? parsedId
      : 0;

  return {
    id: validId,
    kind,
    kindId: BUILDING_PART_KIND_ID[kind],
    ...(mat !== undefined ? { mat } : {}),
    pos: { ts0, s, u, h },
    yawRad: finiteOr(ownField(r, 'yawRad'), 0),
    scaleX: Math.max(0.25, Math.min(8, finiteOr(ownField(r, 'scaleX'), 1))),
    scaleY: Math.max(0.25, Math.min(8, finiteOr(ownField(r, 'scaleY'), 1))),
    scaleZ: Math.max(0.25, Math.min(8, finiteOr(ownField(r, 'scaleZ'), 1))),
    enclosed: ownField(r, 'enclosed') === true,
    patina: Math.max(0, Math.min(1, finiteOr(ownField(r, 'patina'), 0))),
    seed: finiteOr(ownField(r, 'seed'), 1) >>> 0 || 1,
    createdTick: Math.max(0, Math.trunc(finiteOr(ownField(r, 'createdTick'), 0))),
  };
}

function stripControlChars(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) continue;
    out += raw[i];
  }
  return out;
}

function normalizeRingKey(ringKey: unknown): string {
  return typeof ringKey === 'string' ? stripControlChars(ringKey).slice(0, 256) : '';
}

export function sanitizeBuildingRecord(raw: unknown, ringKey: string): BuildingRingSave {
  const safeKey = normalizeRingKey(ringKey);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return emptyBuildingSave(safeKey);
  const rec = raw as Record<string, unknown>;
  if (ownField(rec, 'version') !== 1 || !Array.isArray(ownField(rec, 'parts'))) {
    return emptyBuildingSave(safeKey);
  }
  const rawParts = rec.parts as unknown[];

  const parts: BuildingPartRecord[] = [];
  const usedIds = new Set<number>();
  let nextId = 1;
  for (let i = 0; i < rawParts.length && parts.length < BUILDING_MAX_PARTS; i++) {
    const clean = sanitizePart(rawParts[i]);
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
      if (!record || typeof record !== 'object' || Array.isArray(record)) return;
      const safeKey = normalizeRingKey(
        ownField(record as unknown as Record<string, unknown>, 'ringKey'),
      );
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
        if (
          raw.length > MAX_BUILDING_SAVE_BYTES ||
          textEncoder.encode(raw).byteLength > MAX_BUILDING_SAVE_BYTES
        ) {
          return mem.load(safeKey);
        }
        return sanitizeBuildingRecord(JSON.parse(raw), safeKey);
      } catch {
        return mem.load(safeKey);
      }
    },
    save(record) {
      if (!record || typeof record !== 'object' || Array.isArray(record)) return;
      const safeKey = normalizeRingKey(
        ownField(record as unknown as Record<string, unknown>, 'ringKey'),
      );
      if (!safeKey) return;
      const clean = sanitizeBuildingRecord(record, safeKey);
      mem.save(clean);
      try {
        const serialized = JSON.stringify(clean);
        if (
          serialized.length > MAX_BUILDING_SAVE_BYTES ||
          textEncoder.encode(serialized).byteLength > MAX_BUILDING_SAVE_BYTES
        ) {
          return;
        }
        backing?.setItem(`${STORAGE_PREFIX}${safeKey}`, serialized);
        if (clean.parts.length > 0) {
          void requestPersistentStorageOnce('building');
        }
      } catch {
        // Ignore quota / private browsing errors cleanly.
      }
    },
  };
}
