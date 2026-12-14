// Bounded, prototype-safe, read-only extractors for existing browser stores (#5983).
// Each section catches storage/JSON errors independently so one blocked database or deleted
// thumbnail degrades only that section and never fails the history view or mutates source saves.
import type { RingPos } from '@arcward/core';
import { normalizeCanonicalPath, sanitizeHistoryText, slugifyRingName } from './links.ts';
import { readIdbSections } from './sources-idb.ts';
import type {
  ExplorationRawSnapshot,
  HistorySectionError,
  RawExpeditionJournalInfo,
  RawFastTravelInfo,
  RawFaunaRingSightings,
  RawFieldGuideInfo,
  RawGearInfo,
  RawLoreDecoderInfo,
  RawRingAtlasBookmarkInfo,
  RawRingCodexInfo,
  RawUniverseRingInfo,
  RawVistaBookmarkInfo,
  RawWaypointRingGroup,
} from './types.ts';

const MAX_JSON_BYTES = 262_144;
const MAX_SCAN_KEYS = 512;
const MAX_ARRAY_ITEMS = 512;
const LORE_PREFIX = 'arcward:lore-decoder:';
const GEAR_PREFIX = 'arcward.gear.v1.';
const WAYPOINT_PREFIX = 'arcward.waypoints.v1:';

export interface StorageLikeReader {
  readonly length?: number;
  key?(index: number): string | null;
  getItem(key: string): string | null;
}

export interface BrowserSnapshotReaderOptions {
  readonly storage?: StorageLikeReader | null;
  readonly indexedDB?: IDBFactory | null;
  readonly currentSession?: ExplorationRawSnapshot['currentSession'];
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

function own(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function finiteNumberOrNull(raw: unknown): number | null {
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
}

function validTimestampOrNull(raw: unknown): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return null;
  return raw;
}

function readRingPos(raw: unknown): RingPos | null {
  if (!isPlainRecord(raw)) return null;
  const ts0 = finiteNumberOrNull(own(raw, 'ts0'));
  const s = finiteNumberOrNull(own(raw, 's'));
  const u = finiteNumberOrNull(own(raw, 'u'));
  const h = finiteNumberOrNull(own(raw, 'h'));
  if (ts0 === null || s === null || u === null || h === null) return null;
  return { ts0, s, u, h };
}

function parseJsonBounded(raw: string | null): unknown {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_JSON_BYTES) return null;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

function listStorageKeys(storage: StorageLikeReader, prefix: string): string[] {
  const keys: string[] = [];
  try {
    if (typeof storage.key === 'function' && typeof storage.length === 'number') {
      const limit = Math.min(storage.length, MAX_SCAN_KEYS);
      for (let i = 0; i < limit; i++) {
        const k = storage.key(i);
        if (typeof k === 'string' && k.startsWith(prefix)) keys.push(k);
      }
    }
  } catch {
    return [];
  }
  return keys;
}

function readExpeditionJournal(storage: StorageLikeReader): RawExpeditionJournalInfo | null {
  const parsed = parseJsonBounded(storage.getItem('arcward.journal.v1'));
  if (!isPlainRecord(parsed)) return null;

  const rings: RawExpeditionJournalInfo['rings'][number][] = [];
  const rawRings = own(parsed, 'rings');
  if (isPlainRecord(rawRings)) {
    for (const [rk, rawRec] of Object.entries(rawRings)) {
      if (rings.length >= MAX_ARRAY_ITEMS) break;
      if (!isPlainRecord(rawRec)) continue;
      const worldName = sanitizeHistoryText(own(rawRec, 'worldName'), 80) || rk;
      const generatorId = sanitizeHistoryText(own(rawRec, 'generator'), 80) || 'ring-v1';
      const habitatClass = sanitizeHistoryText(own(rawRec, 'habitatClass'), 48) || 'Open Ring';
      const rawMiles = own(rawRec, 'milestones');
      const milestones: Record<string, number> = {};
      if (isPlainRecord(rawMiles)) {
        for (const [mId, mTs] of Object.entries(rawMiles)) {
          const ts = validTimestampOrNull(mTs);
          if (ts !== null) milestones[sanitizeHistoryText(mId, 48)] = ts;
        }
      }
      rings.push({
        ringKey: sanitizeHistoryText(rk, 160),
        ringSlug: slugifyRingName(worldName),
        worldName,
        generatorId,
        habitatClass,
        walkDistanceM: finiteNumberOrNull(own(rawRec, 'walkDistanceM')) ?? 0,
        flightDistanceM: finiteNumberOrNull(own(rawRec, 'flightDistanceM')) ?? 0,
        timeExploringS: finiteNumberOrNull(own(rawRec, 'timeExploringS')) ?? 0,
        milestones,
      });
    }
  }

  const entries: RawExpeditionJournalInfo['entries'][number][] = [];
  const rawEntries = own(parsed, 'entries');
  if (Array.isArray(rawEntries)) {
    for (let i = 0; i < rawEntries.length && entries.length < MAX_ARRAY_ITEMS; i++) {
      const item = rawEntries[i];
      if (!isPlainRecord(item)) continue;
      const id = sanitizeHistoryText(own(item, 'id'), 96);
      const ringKey = sanitizeHistoryText(own(item, 'ringKey'), 160);
      if (!id || !ringKey) continue;
      const deepLinkUrl = sanitizeHistoryText(own(item, 'deepLinkUrl'), 512) || undefined;
      const linkInfo = deepLinkUrl ? normalizeCanonicalPath(deepLinkUrl) : null;
      entries.push({
        id,
        ringKey,
        worldName: sanitizeHistoryText(own(item, 'worldName'), 80) || ringKey,
        createdAtMs: validTimestampOrNull(own(item, 'createdAtMs')),
        note: sanitizeHistoryText(own(item, 'note'), 240),
        pinned: own(item, 'pinned') === true,
        generator: sanitizeHistoryText(own(item, 'generator'), 80) || 'ring-v1',
        habitatClass: sanitizeHistoryText(own(item, 'habitatClass'), 48) || 'Open Ring',
        stripLabel: sanitizeHistoryText(own(item, 'stripLabel'), 64) || null,
        posS: finiteNumberOrNull(own(item, 'posS')) ?? 0,
        posU: finiteNumberOrNull(own(item, 'posU')) ?? 0,
        altitudeM: finiteNumberOrNull(own(item, 'altitudeM')) ?? 0,
        mode: sanitizeHistoryText(own(item, 'mode'), 24) || 'walk',
        deepLinkUrl: linkInfo?.path ?? undefined,
        author: sanitizeHistoryText(own(item, 'author'), 48) || 'local',
        context: linkInfo?.context ?? undefined,
      });
    }
  }

  return { rings, entries };
}

function readFastTravel(storage: StorageLikeReader): RawFastTravelInfo | null {
  const parsed = parseJsonBounded(storage.getItem('arcward.fasttravel.v1'));
  if (!isPlainRecord(parsed)) return null;
  const rawRings = own(parsed, 'rings');
  if (!isPlainRecord(rawRings)) return null;
  const rings: RawFastTravelInfo['rings'][number][] = [];
  for (const [rk, rawRec] of Object.entries(rawRings)) {
    if (rings.length >= MAX_ARRAY_ITEMS) break;
    if (!isPlainRecord(rawRec)) continue;
    const history: RawFastTravelInfo['rings'][number]['history'][number][] = [];
    const rawHistory = own(rawRec, 'history');
    if (Array.isArray(rawHistory)) {
      for (let i = 0; i < rawHistory.length && history.length < 32; i++) {
        const h = rawHistory[i];
        if (!isPlainRecord(h)) continue;
        const pos = readRingPos(own(h, 'pos'));
        const id = sanitizeHistoryText(own(h, 'id'), 80);
        if (!id || !pos) continue;
        history.push({
          id,
          label: sanitizeHistoryText(own(h, 'label'), 80) || 'Jump site',
          pos,
          mode: sanitizeHistoryText(own(h, 'mode'), 16) || 'walk',
          visitedAtMs: validTimestampOrNull(own(h, 'visitedAtMs')),
        });
      }
    }
    const bookmarks: RawFastTravelInfo['rings'][number]['bookmarks'][number][] = [];
    const rawBm = own(rawRec, 'bookmarks');
    if (Array.isArray(rawBm)) {
      for (let i = 0; i < rawBm.length && bookmarks.length < 32; i++) {
        const b = rawBm[i];
        if (!isPlainRecord(b)) continue;
        const pos = readRingPos(own(b, 'pos'));
        const id = sanitizeHistoryText(own(b, 'id'), 80);
        if (!id || !pos) continue;
        bookmarks.push({
          id,
          label: sanitizeHistoryText(own(b, 'label'), 80) || 'Saved site',
          pos,
          createdAtMs: validTimestampOrNull(own(b, 'createdAtMs')),
        });
      }
    }
    rings.push({
      ringKey: sanitizeHistoryText(rk, 160),
      history,
      bookmarks,
    });
  }
  return { rings };
}

function readRingAtlasBookmarks(storage: StorageLikeReader): RawRingAtlasBookmarkInfo[] {
  const parsed = parseJsonBounded(storage.getItem('arcward.atlas.v1'));
  const items = Array.isArray(parsed)
    ? parsed
    : isPlainRecord(parsed) && Array.isArray(own(parsed, 'bookmarks'))
      ? (own(parsed, 'bookmarks') as unknown[])
      : [];
  const out: RawRingAtlasBookmarkInfo[] = [];
  for (let i = 0; i < items.length && out.length < MAX_ARRAY_ITEMS; i++) {
    const item = items[i];
    if (!isPlainRecord(item)) continue;
    const id = sanitizeHistoryText(own(item, 'id'), 96);
    const ringKey = sanitizeHistoryText(own(item, 'ringKey'), 160);
    const s = finiteNumberOrNull(own(item, 's'));
    const u = finiteNumberOrNull(own(item, 'u'));
    const h = finiteNumberOrNull(own(item, 'h'));
    if (!id || !ringKey || s === null || u === null || h === null) continue;
    const pathKind = own(item, 'pathKind') === '/w' ? '/w' : '/r';
    out.push({
      id,
      ringKey,
      pathKind,
      s,
      u,
      h,
      yaw: finiteNumberOrNull(own(item, 'yaw')) ?? undefined,
      pitch: finiteNumberOrNull(own(item, 'pitch')) ?? undefined,
      label: sanitizeHistoryText(own(item, 'label'), 64) || 'Saved spot',
      createdAt: validTimestampOrNull(own(item, 'createdAt')),
      ringName: sanitizeHistoryText(own(item, 'ringName'), 80) || undefined,
      generatorId: sanitizeHistoryText(own(item, 'generatorId'), 80) || undefined,
    });
  }
  return out;
}

function readCustomWaypoints(storage: StorageLikeReader): RawWaypointRingGroup[] {
  const out: RawWaypointRingGroup[] = [];
  for (const key of listStorageKeys(storage, WAYPOINT_PREFIX)) {
    const suffix = key.slice(WAYPOINT_PREFIX.length);
    const sep = suffix.lastIndexOf(':');
    const ringName = sep > 0 ? suffix.slice(0, sep) : suffix;
    const ringClass = sep > 0 ? suffix.slice(sep + 1) : 'ring';
    const parsed = parseJsonBounded(storage.getItem(key));
    if (!Array.isArray(parsed)) continue;
    const pins: RawWaypointRingGroup['pins'][number][] = [];
    for (let i = 0; i < parsed.length && pins.length < 64; i++) {
      const p = parsed[i];
      if (!isPlainRecord(p)) continue;
      const id = sanitizeHistoryText(own(p, 'id'), 80);
      const pos = readRingPos(own(p, 'pos'));
      if (!id || !pos) continue;
      pins.push({
        id,
        name: sanitizeHistoryText(own(p, 'name'), 48) || 'Pinned site',
        summary: sanitizeHistoryText(own(p, 'summary'), 96) || 'Personal waypoint',
        pos,
        createdAtMs: validTimestampOrNull(own(p, 'createdAtMs')),
      });
    }
    if (pins.length > 0) {
      out.push({ ringName, ringClass, pins });
    }
  }
  return out;
}

function readFaunaSightings(storage: StorageLikeReader): RawFaunaRingSightings[] {
  const parsed = parseJsonBounded(storage.getItem('arcward.fauna.sightings.v1'));
  if (!isPlainRecord(parsed)) return [];
  const rawRings = isPlainRecord(own(parsed, 'rings'))
    ? (own(parsed, 'rings') as Record<string, unknown>)
    : parsed;
  const out: RawFaunaRingSightings[] = [];
  for (const [rk, val] of Object.entries(rawRings)) {
    if (out.length >= MAX_ARRAY_ITEMS) break;
    if (rk === 'v' || rk === 'version') continue;
    const idsRaw = Array.isArray(val)
      ? val
      : isPlainRecord(val) && Array.isArray(own(val, 'speciesIds'))
        ? (own(val, 'speciesIds') as unknown[])
        : isPlainRecord(val) && Array.isArray(own(val, 'discoveredIds'))
          ? (own(val, 'discoveredIds') as unknown[])
          : [];
    const speciesIds: number[] = [];
    for (const id of idsRaw) {
      if (typeof id === 'number' && Number.isSafeInteger(id) && id >= 0) {
        speciesIds.push(id);
      }
    }
    if (speciesIds.length > 0) {
      out.push({
        ringKey: sanitizeHistoryText(rk, 160),
        speciesIds,
        observedAtMs: isPlainRecord(val) ? validTimestampOrNull(own(val, 'observedAtMs')) : null,
      });
    }
  }
  return out;
}

function readRingCodex(storage: StorageLikeReader): RawRingCodexInfo[] {
  const parsed = parseJsonBounded(storage.getItem('arcward.ring-codex.discoveries.v1'));
  if (!isPlainRecord(parsed)) return [];
  const ringsObj = isPlainRecord(own(parsed, 'rings'))
    ? (own(parsed, 'rings') as Record<string, unknown>)
    : parsed;
  const out: RawRingCodexInfo[] = [];
  for (const [rk, rawMap] of Object.entries(ringsObj)) {
    if (out.length >= MAX_ARRAY_ITEMS) break;
    if (!isPlainRecord(rawMap)) continue;
    const landmarks: RawRingCodexInfo['landmarks'][number][] = [];
    for (const [lmId, rec] of Object.entries(rawMap)) {
      if (!isPlainRecord(rec)) continue;
      landmarks.push({
        id: sanitizeHistoryText(lmId, 64),
        name: sanitizeHistoryText(own(rec, 'name'), 80) || undefined,
        worldS: finiteNumberOrNull(own(rec, 'worldS')) ?? 0,
        discoveredAtMs: validTimestampOrNull(own(rec, 'discoveredAtMs')),
      });
    }
    if (landmarks.length > 0) {
      out.push({ ringKey: sanitizeHistoryText(rk, 160), landmarks });
    }
  }
  return out;
}

function readLoreDecoder(storage: StorageLikeReader): RawLoreDecoderInfo[] {
  const out: RawLoreDecoderInfo[] = [];
  for (const key of listStorageKeys(storage, LORE_PREFIX)) {
    const parsed = parseJsonBounded(storage.getItem(key));
    if (!isPlainRecord(parsed) || own(parsed, 'version') !== 1) continue;
    const ringKey =
      sanitizeHistoryText(own(parsed, 'ringKey'), 160) || key.slice(LORE_PREFIX.length);
    const sightingsRaw = own(parsed, 'sightings');
    const sightings: Record<string, number> = {};
    if (isPlainRecord(sightingsRaw)) {
      for (const [concept, count] of Object.entries(sightingsRaw)) {
        if (typeof count === 'number' && Number.isFinite(count) && count > 0) {
          sightings[sanitizeHistoryText(concept, 48)] = Math.floor(count);
        }
      }
    }
    const decodedRaw = own(parsed, 'decoded');
    const decoded = Array.isArray(decodedRaw)
      ? decodedRaw.map((c) => sanitizeHistoryText(c, 48)).filter(Boolean)
      : [];
    const studiedRaw = own(parsed, 'studiedSites');
    const studiedSites = Array.isArray(studiedRaw)
      ? studiedRaw.map((s) => sanitizeHistoryText(s, 128)).filter(Boolean)
      : [];
    out.push({ ringKey, sightings, decoded, studiedSites });
  }
  return out;
}

function readVistaBookmarks(storage: StorageLikeReader): RawVistaBookmarkInfo[] {
  const parsed = parseJsonBounded(storage.getItem('arcward.vista-bookmarks.v1'));
  if (!Array.isArray(parsed)) return [];
  const out: RawVistaBookmarkInfo[] = [];
  for (let i = 0; i < parsed.length && out.length < 64; i++) {
    const item = parsed[i];
    if (!isPlainRecord(item)) continue;
    const id = sanitizeHistoryText(own(item, 'id'), 96);
    const path = normalizeCanonicalPath(own(item, 'path')).path;
    if (!id || !path) continue;
    out.push({
      id,
      label: sanitizeHistoryText(own(item, 'label'), 64) || 'Saved Vista',
      path,
      ring: sanitizeHistoryText(own(item, 'ring'), 128),
      ringClass: sanitizeHistoryText(own(item, 'ringClass'), 64),
      sector: sanitizeHistoryText(own(item, 'sector'), 64) || undefined,
      savedAt: validTimestampOrNull(own(item, 'savedAt')),
    });
  }
  return out;
}

function readGearRecords(storage: StorageLikeReader): RawGearInfo[] {
  const out: RawGearInfo[] = [];
  for (const key of listStorageKeys(storage, GEAR_PREFIX)) {
    const parsed = parseJsonBounded(storage.getItem(key));
    if (!isPlainRecord(parsed)) continue;
    const ringKey = sanitizeHistoryText(own(parsed, 'ringKey'), 160);
    if (!ringKey) continue;
    const beaconsRaw = own(parsed, 'beacons');
    const beacons: RawGearInfo['beacons'][number][] = [];
    if (Array.isArray(beaconsRaw)) {
      for (const b of beaconsRaw) {
        if (!isPlainRecord(b)) continue;
        const pos = readRingPos(own(b, 'pos'));
        const id = sanitizeHistoryText(own(b, 'id'), 80);
        if (!id || !pos) continue;
        beacons.push({
          id,
          label: sanitizeHistoryText(own(b, 'label'), 80) || 'Beacon',
          pos,
          deployedAtS: finiteNumberOrNull(own(b, 'deployedAtS')) ?? 0,
        });
      }
    }
    const rawParked = own(parsed, 'parkedVehicle');
    let parkedVehicle: RawGearInfo['parkedVehicle'] = null;
    if (isPlainRecord(rawParked)) {
      const kind = sanitizeHistoryText(own(rawParked, 'kind'), 24);
      const pos = readRingPos(own(rawParked, 'pos'));
      if ((kind === 'suit' || kind === 'flycycle' || kind === 'ship' || kind === 'glider') && pos) {
        parkedVehicle = {
          kind,
          label: sanitizeHistoryText(own(rawParked, 'label'), 64) || undefined,
          pos,
          sectorCode: sanitizeHistoryText(own(rawParked, 'sectorCode'), 64) || undefined,
          observedAtMs: validTimestampOrNull(own(rawParked, 'observedAtMs')),
        };
      }
    }
    out.push({
      ringKey,
      equippedSuit: sanitizeHistoryText(own(parsed, 'equippedSuit'), 32) || 'none',
      beacons,
      parkedVehicle,
    });
  }
  return out;
}

function readUniverseRings(storage: StorageLikeReader): RawUniverseRingInfo[] {
  const parsed = parseJsonBounded(storage.getItem('arcward.universe.v1'));
  const rawSystems = Array.isArray(parsed)
    ? parsed
    : isPlainRecord(parsed) && Array.isArray(own(parsed, 'systems'))
      ? (own(parsed, 'systems') as unknown[])
      : [];
  const out: RawUniverseRingInfo[] = [];
  for (let i = 0; i < rawSystems.length && out.length < 64; i++) {
    const s = rawSystems[i];
    if (!isPlainRecord(s)) continue;
    const id = sanitizeHistoryText(own(s, 'id'), 64);
    const name = sanitizeHistoryText(own(s, 'name'), 80);
    const address = normalizeCanonicalPath(own(s, 'address')).path;
    if (!id || !name || !address) continue;
    out.push({
      id,
      name,
      ringClass: sanitizeHistoryText(own(s, 'ringClass'), 32) || 'great',
      address,
      discovered: own(s, 'discovered') === true,
    });
  }
  return out;
}

function readFieldGuide(storage: StorageLikeReader): RawFieldGuideInfo | null {
  const parsed = parseJsonBounded(storage.getItem('arcward.fieldguide.v1'));
  if (!isPlainRecord(parsed)) return null;
  const rawIds = own(parsed, 'unlockedIds') ?? own(parsed, 'milestones');
  if (!Array.isArray(rawIds)) return null;
  return {
    unlockedIds: rawIds.map((x) => sanitizeHistoryText(x, 64)).filter(Boolean),
    updatedAtMs: validTimestampOrNull(own(parsed, 'updatedAtMs')),
  };
}

/** Reads all federated browser history sources on demand without modifying any existing save store. */
export async function readExplorationSnapshotFromBrowser(
  opts: BrowserSnapshotReaderOptions = {},
): Promise<ExplorationRawSnapshot> {
  const sectionErrors: HistorySectionError[] = [];

  let storage: StorageLikeReader | null = opts.storage ?? null;
  if (opts.storage === undefined) {
    try {
      storage = typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : null;
    } catch {
      storage = null;
      sectionErrors.push({
        source: 'expedition-journal',
        message: 'localStorage blocked by browser privacy settings',
      });
    }
  }

  let idb: IDBFactory | null = opts.indexedDB ?? null;
  if (opts.indexedDB === undefined) {
    try {
      idb = typeof globalThis.indexedDB !== 'undefined' ? globalThis.indexedDB : null;
    } catch {
      idb = null;
    }
  }

  const idbRes = await readIdbSections(idb);
  sectionErrors.push(...idbRes.errors);

  if (!storage) {
    return {
      currentSession: opts.currentSession ?? null,
      atlasRings: idbRes.atlasRings,
      fieldJournals: idbRes.fieldJournals,
      dayPostcards: idbRes.dayPostcards,
      sectionErrors,
    };
  }

  const safeRead = <T>(source: HistorySectionError['source'], fn: () => T, fallback: T): T => {
    try {
      return fn();
    } catch {
      sectionErrors.push({ source, message: `Could not read ${source} storage` });
      return fallback;
    }
  };

  return {
    currentSession: opts.currentSession ?? null,
    atlasRings: idbRes.atlasRings,
    fieldJournals: idbRes.fieldJournals,
    dayPostcards: idbRes.dayPostcards,
    expeditionJournal: safeRead('expedition-journal', () => readExpeditionJournal(storage), null),
    fastTravel: safeRead('fast-travel', () => readFastTravel(storage), null),
    ringAtlasBookmarks: safeRead('ring-atlas', () => readRingAtlasBookmarks(storage), []),
    customWaypoints: safeRead('waypoints', () => readCustomWaypoints(storage), []),
    fieldGuide: safeRead('field-guide', () => readFieldGuide(storage), null),
    faunaSightings: safeRead('fauna', () => readFaunaSightings(storage), []),
    ringCodex: safeRead('ring-codex', () => readRingCodex(storage), []),
    loreDecoder: safeRead('lore-decoder', () => readLoreDecoder(storage), []),
    vistaBookmarks: safeRead('vista-bookmarks', () => readVistaBookmarks(storage), []),
    gearRecords: safeRead('gear', () => readGearRecords(storage), []),
    universeRings: safeRead('system-space', () => readUniverseRings(storage), []),
    sectionErrors,
  };
}
