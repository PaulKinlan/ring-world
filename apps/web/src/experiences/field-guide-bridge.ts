// Pure persistence, shareable `/r/` link formatter, and zero-HUD-spam CustomEvent bridge
// connecting discovered Signature World Experiences & ring-unique specimens to the Field Guide (#5678).
import { absS, type RingKey, type RingPos, TILE_BASE_M } from '@arcward/core';
import {
  type EventTargetLike,
  EXPERIENCES_STORAGE_KEY,
  MAX_EXPERIENCE_RECORDS,
  MAX_EXPERIENCES_STORAGE_BYTES,
  MAX_SPECIMEN_RECORDS,
  type PersistedExperienceRecord,
  type PersistedSpecimenRecord,
  RING_SPECIMEN_EVENT,
  type RingSpecimenCategory,
  type RingSpecimenDiscoveryDetail,
  SPECIMENS_STORAGE_KEY,
  type StorageLike,
  WORLD_EXPERIENCE_EVENT,
  WORLD_EXPERIENCE_KINDS,
  type WorldExperienceDiscoveryDetail,
  type WorldExperienceKind,
  type WorldExperienceSite,
} from './types.ts';

const VALID_EXPERIENCE_KINDS: ReadonlySet<string> = new Set(WORLD_EXPERIENCE_KINDS);
const VALID_SPECIMEN_CATEGORIES: ReadonlySet<string> = new Set<RingSpecimenCategory>([
  'fauna-morphology',
  'flora-lineage',
  'province-anomaly',
]);

function sanitizeSlug(raw: string, maxLen = 64): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!cleaned) return 'ring';
  return cleaned.length > maxLen ? cleaned.slice(0, maxLen).replace(/-+$/g, '') || 'ring' : cleaned;
}

function safeAbsS(pos: RingPos): number {
  const raw = absS(pos);
  if (Number.isFinite(raw)) return raw;
  return (
    (Number.isFinite(pos.ts0) ? pos.ts0 : 0) * TILE_BASE_M + (Number.isFinite(pos.s) ? pos.s : 0)
  );
}

/** Builds a clean, deterministic shareable `/r/<ring>` path pointing to a discovered coordinate. */
export function buildWorldExperienceSharePath(ringName: string, pos: RingPos): string {
  const slug = sanitizeSlug(ringName);
  const sM = Math.round(safeAbsS(pos));
  const uM = Math.round(Number.isFinite(pos.u) ? pos.u : 0);
  return `/r/${slug}?s=${sM}&u=${uM}`;
}

function defaultExperienceLabel(kind: WorldExperienceKind, provinceStyleId: string): string {
  const province = provinceStyleId
    .replace(/[-_]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((p) => `${p[0]?.toUpperCase() ?? ''}${p.slice(1)}`)
    .join(' ');
  const suffix = province ? ` · ${province}` : '';
  switch (kind) {
    case 'monolith-sanctuary':
      return `Resonant Monolith Sanctuary${suffix}`;
    case 'biolum-bloom-valley':
      return `Dusk Bioluminescent Bloom Valley${suffix}`;
    case 'tidal-mirror-basin':
      return `Tidal Mirror Salt Basin${suffix}`;
    case 'geothermal-updraft-spire':
      return `Geothermal Updraft Spire${suffix}`;
    case 'migration-corridor':
      return `Seasonal Migration Corridor${suffix}`;
  }
}

/** Converts a discovered `WorldExperienceSite` into a structured Field Guide event payload. */
export function buildWorldExperienceDiscoveryDetail(
  site: WorldExperienceSite,
  ringName: string,
  discoveredAtMs: number,
): WorldExperienceDiscoveryDetail {
  const sharePath = buildWorldExperienceSharePath(ringName, site.pos);
  let corridorLengthKm: number | undefined;
  if (site.corridorWaypoints && site.corridorWaypoints.length >= 2) {
    let totalM = 0;
    for (let i = 1; i < site.corridorWaypoints.length; i++) {
      const a = site.corridorWaypoints[i - 1];
      const b = site.corridorWaypoints[i];
      if (!a || !b) continue;
      totalM += Math.hypot(
        safeAbsS(b) - safeAbsS(a),
        (Number.isFinite(b.u) ? b.u : 0) - (Number.isFinite(a.u) ? a.u : 0),
      );
    }
    if (totalM > 0) corridorLengthKm = Number((totalM / 1000).toFixed(1));
  }

  return {
    ringKey: site.ringKey,
    ringName: ringName.trim() || 'Ring',
    siteId: site.id,
    kind: site.kind,
    label: defaultExperienceLabel(site.kind, site.provinceStyleId),
    provinceStyleId: site.provinceStyleId,
    peakWindow: site.peakWindow,
    ...(site.builderStyleFamily ? { builderStyleFamily: site.builderStyleFamily } : {}),
    ...(site.inscriptionConcepts && site.inscriptionConcepts.length > 0
      ? { inscriptionConcepts: site.inscriptionConcepts.slice(0, 5) }
      : {}),
    ...(typeof site.updraftMps === 'number' &&
    Number.isFinite(site.updraftMps) &&
    site.updraftMps > 0
      ? { updraftMps: Number(site.updraftMps.toFixed(1)) }
      : {}),
    ...(corridorLengthKm !== undefined ? { corridorLengthKm } : {}),
    sharePath,
    discoveredAtMs: Number.isFinite(discoveredAtMs) ? Math.floor(discoveredAtMs) : 0,
  };
}

function isOwnString(rec: Record<string, unknown>, key: string): string | null {
  if (!Object.hasOwn(rec, key)) return null;
  const v = rec[key];
  return typeof v === 'string' && v.trim().length > 0 ? v.trim() : null;
}

function isOwnFinite(rec: Record<string, unknown>, key: string): number | null {
  if (!Object.hasOwn(rec, key)) return null;
  const v = rec[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/** Validates and normalizes parsed JSON storage records with strict prototype-pollution safety. */
export function normalizePersistedExperiences(raw: unknown): PersistedExperienceRecord[] {
  if (!Array.isArray(raw)) return [];
  const out: PersistedExperienceRecord[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < raw.length && out.length < MAX_EXPERIENCE_RECORDS; i++) {
    const item = raw[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const ringKey = isOwnString(rec, 'ringKey');
    const siteId = isOwnString(rec, 'siteId');
    const kind = isOwnString(rec, 'kind');
    const provinceStyleId = isOwnString(rec, 'provinceStyleId') ?? 'unknown';
    const sharePath = isOwnString(rec, 'sharePath') ?? '/r/ring';
    const discoveredAtMs = isOwnFinite(rec, 'discoveredAtMs') ?? 0;
    if (!ringKey || !siteId || !kind || !VALID_EXPERIENCE_KINDS.has(kind)) continue;
    const dedupeKey = `${ringKey}::${siteId}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    out.push({
      ringKey,
      siteId,
      kind: kind as WorldExperienceKind,
      provinceStyleId,
      discoveredAtMs,
      sharePath,
    });
  }
  return out;
}

/** Reads persisted discoveries safely from `localStorage` with strict `16 KB` pre-parse guard. */
export function readDiscoveredExperiences(
  storage: StorageLike | null | undefined,
): PersistedExperienceRecord[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(EXPERIENCES_STORAGE_KEY);
    if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_EXPERIENCES_STORAGE_BYTES) {
      return [];
    }
    return normalizePersistedExperiences(JSON.parse(raw));
  } catch {
    return [];
  }
}

/** Persists discoveries safely inside `arcward.experiences.v1`, trimming oldest entries to stay `<= 16 KB`. */
export function writeDiscoveredExperiences(
  storage: StorageLike | null | undefined,
  records: readonly PersistedExperienceRecord[],
): boolean {
  if (!storage) return false;
  const trimmed = records.slice(-MAX_EXPERIENCE_RECORDS);
  let start = 0;
  let serialized = JSON.stringify(trimmed);
  while (serialized.length > MAX_EXPERIENCES_STORAGE_BYTES && start < trimmed.length) {
    start++;
    serialized = JSON.stringify(trimmed.slice(start));
  }
  if (serialized.length > MAX_EXPERIENCES_STORAGE_BYTES) {
    return false;
  }
  try {
    storage.setItem(EXPERIENCES_STORAGE_KEY, serialized);
    return true;
  } catch {
    return false;
  }
}

/** Dispatches `'arcward:world-experience'` onto `document` (zero HUD overlays created). */
export function dispatchWorldExperienceDiscovery(
  target: EventTargetLike | null | undefined,
  detail: WorldExperienceDiscoveryDetail,
): boolean {
  if (!target || typeof CustomEvent !== 'function') return false;
  try {
    return target.dispatchEvent(new CustomEvent(WORLD_EXPERIENCE_EVENT, { detail }));
  } catch {
    return false;
  }
}

/** Dispatches `'arcward:ring-specimen'` for ring-unique fauna morphology or alien flora sightings. */
export function dispatchRingSpecimenDiscovery(
  target: EventTargetLike | null | undefined,
  detail: RingSpecimenDiscoveryDetail,
): boolean {
  if (!target || typeof CustomEvent !== 'function') return false;
  try {
    return target.dispatchEvent(new CustomEvent(RING_SPECIMEN_EVENT, { detail }));
  } catch {
    return false;
  }
}

/** Validates and normalizes persisted specimen records with strict prototype-pollution safety. */
export function normalizePersistedSpecimens(raw: unknown): PersistedSpecimenRecord[] {
  if (!Array.isArray(raw)) return [];
  const out: PersistedSpecimenRecord[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < raw.length && out.length < MAX_SPECIMEN_RECORDS; i++) {
    const item = raw[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const category = isOwnString(rec, 'category');
    const ringKey = isOwnString(rec, 'ringKey');
    const specimenId = isOwnString(rec, 'specimenId');
    const name = isOwnString(rec, 'name');
    const archetype = isOwnString(rec, 'archetype');
    const traitsSummary = isOwnString(rec, 'traitsSummary') ?? '';
    if (
      !category ||
      !VALID_SPECIMEN_CATEGORIES.has(category) ||
      !ringKey ||
      !specimenId ||
      !name ||
      !archetype
    ) {
      continue;
    }
    const dedupeKey = `${ringKey}::${category}::${specimenId}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    const gravityG = isOwnFinite(rec, 'gravityG');
    const starClass = isOwnString(rec, 'starClass');
    const sharePath = isOwnString(rec, 'sharePath');
    const discoveredAtMs = isOwnFinite(rec, 'discoveredAtMs') ?? 0;
    out.push({
      category: category as RingSpecimenCategory,
      ringKey,
      specimenId,
      name,
      archetype,
      traitsSummary,
      ...(gravityG !== null && gravityG > 0 ? { gravityG } : {}),
      ...(starClass ? { starClass } : {}),
      ...(sharePath ? { sharePath } : {}),
      discoveredAtMs,
    });
  }
  return out;
}

/** Reads persisted ring-unique specimens safely with strict `16 KB` pre-parse guard. */
export function readDiscoveredSpecimens(
  storage: StorageLike | null | undefined,
): PersistedSpecimenRecord[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(SPECIMENS_STORAGE_KEY);
    if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_EXPERIENCES_STORAGE_BYTES) {
      return [];
    }
    return normalizePersistedSpecimens(JSON.parse(raw));
  } catch {
    return [];
  }
}

/** Persists specimens safely inside `arcward.specimens.v1`, staying `<= 16 KB`. */
export function writeDiscoveredSpecimens(
  storage: StorageLike | null | undefined,
  records: readonly PersistedSpecimenRecord[],
): boolean {
  if (!storage) return false;
  const trimmed = records.slice(-MAX_SPECIMEN_RECORDS);
  let start = 0;
  let serialized = JSON.stringify(trimmed);
  while (serialized.length > MAX_EXPERIENCES_STORAGE_BYTES && start < trimmed.length) {
    start++;
    serialized = JSON.stringify(trimmed.slice(start));
  }
  if (serialized.length > MAX_EXPERIENCES_STORAGE_BYTES) {
    return false;
  }
  try {
    storage.setItem(SPECIMENS_STORAGE_KEY, serialized);
    return true;
  } catch {
    return false;
  }
}

/** Formats slug identifiers into calm title-cased display words. */
export function formatSpecimenSlug(raw: string): string {
  return raw
    .replace(/[-_]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((p) => `${p[0]?.toUpperCase() ?? ''}${p.slice(1)}`)
    .join(' ');
}

/** Broadcasts undiscovered `WorldExperienceSite` targets onto `document` for soft compass fallback (#6607). */
export function dispatchExperienceTargets(
  target: EventTargetLike | null | undefined,
  eventName: string,
  ringKey: RingKey,
  sites: readonly WorldExperienceSite[],
  isDiscovered: (site: WorldExperienceSite) => boolean,
): boolean {
  if (!target || typeof CustomEvent !== 'function') return false;
  const pending = sites
    .filter((site) => !isDiscovered(site))
    .map((site) => ({ id: site.id, kind: site.kind, pos: site.pos }));
  try {
    return target.dispatchEvent(
      new CustomEvent(eventName, {
        detail: { active: pending.length > 0, ringKey, sites: pending },
      }),
    );
  } catch {
    return false;
  }
}
