// Storage helpers for `?flags=gear` (`arcward.gear.v1.<ringKey>`, localStorage + async OPFS).
import { GEAR_SNAPSHOT_VERSION, type GearSnapshot, MAX_DEPLOYED_BEACONS } from '@arcward/sim';

export const GEAR_STORAGE_PREFIX = 'arcward.gear.v1.';
/** Maximum serialized UTF-8 payload accepted before `JSON.parse` when reading gear saves. */
export const MAX_GEAR_STORAGE_BYTES = 262_144;
/** Maximum length of a sanitized gear ringKey segment. */
export const MAX_GEAR_RING_KEY_LEN = 256;
/** Maximum number of repaired transit segment ids accepted from untrusted gear storage. */
export const MAX_REPAIRED_TRANSIT_SEGMENTS = 256;

const MAX_BEACON_LABEL_LEN = 128;
const MAX_ID_LEN = 128;
const textEncoder = new TextEncoder();

function ownField(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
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

function sanitizeText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  return stripControlChars(raw).trim().slice(0, maxLen);
}

function isWithinByteBudget(raw: string): boolean {
  if (raw.length > MAX_GEAR_STORAGE_BYTES) return false;
  return textEncoder.encode(raw).byteLength <= MAX_GEAR_STORAGE_BYTES;
}

export function gearStorageKey(ringKey: string): string {
  const safe =
    typeof ringKey === 'string'
      ? stripControlChars(ringKey)
          .slice(0, MAX_GEAR_RING_KEY_LEN)
          .replace(/[^a-z0-9:_-]/gi, '_')
      : '';
  return `${GEAR_STORAGE_PREFIX}${safe || 'default'}`;
}

export function gearRingKey(
  spec: { ringClass: string; seed: string | bigint } | undefined,
): string {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return 'no-ring';
  const ringClass = sanitizeText(spec.ringClass, 64);
  if (!ringClass) return 'no-ring';
  const rawSeed = spec.seed;
  const seedStr =
    typeof rawSeed === 'bigint'
      ? rawSeed.toString()
      : typeof rawSeed === 'number' && Number.isFinite(rawSeed)
        ? String(rawSeed)
        : typeof rawSeed === 'string'
          ? sanitizeText(rawSeed, 128)
          : '';
  if (!seedStr) return 'no-ring';
  return `${ringClass}:${seedStr}`.slice(0, MAX_GEAR_RING_KEY_LEN);
}

export function normalizeGearSnapshot(raw: unknown): GearSnapshot | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const src = raw as Record<string, unknown>;
  if (ownField(src, 'version') !== GEAR_SNAPSHOT_VERSION) return null;
  const ringKey = sanitizeText(ownField(src, 'ringKey'), MAX_GEAR_RING_KEY_LEN);
  if (!ringKey) return null;
  const activeLens = sanitizeText(ownField(src, 'activeLens'), MAX_ID_LEN);
  const equippedSuit = sanitizeText(ownField(src, 'equippedSuit'), MAX_ID_LEN);
  if (!activeLens || !equippedSuit) return null;

  const rawUnlockedLensIds = ownField(src, 'unlockedLensIds');
  const unlockedLensIds = Array.isArray(rawUnlockedLensIds)
    ? [
        ...new Set(
          rawUnlockedLensIds
            .map((x) => sanitizeText(x, MAX_ID_LEN))
            .filter((x): x is GearSnapshot['unlockedLensIds'][number] => x.length > 0),
        ),
      ].slice(0, 32)
    : (['standard'] as const);
  const rawUnlockedSuitTiers = ownField(src, 'unlockedSuitTiers');
  const unlockedSuitTiers = Array.isArray(rawUnlockedSuitTiers)
    ? [
        ...new Set(
          rawUnlockedSuitTiers
            .map((x) => sanitizeText(x, MAX_ID_LEN))
            .filter((x): x is GearSnapshot['unlockedSuitTiers'][number] => x.length > 0),
        ),
      ].slice(0, 32)
    : (['none'] as const);

  const rawBeaconsVal = ownField(src, 'beacons');
  const rawBeacons = Array.isArray(rawBeaconsVal) ? rawBeaconsVal : [];
  const beacons: GearSnapshot['beacons'][number][] = [];
  const seenBeaconIds = new Set<string>();
  for (const b of rawBeacons) {
    if (beacons.length >= MAX_DEPLOYED_BEACONS) break;
    if (!b || typeof b !== 'object' || Array.isArray(b)) continue;
    const item = b as Record<string, unknown>;
    const id = sanitizeText(ownField(item, 'id'), MAX_ID_LEN);
    if (!id) continue;
    if (seenBeaconIds.has(id)) continue;
    const rawPos = ownField(item, 'pos');
    if (!rawPos || typeof rawPos !== 'object' || Array.isArray(rawPos)) continue;
    const pos = rawPos as Record<string, unknown>;
    const ts0 = ownField(pos, 'ts0');
    const s = ownField(pos, 's');
    const u = ownField(pos, 'u');
    const h = ownField(pos, 'h');
    if (
      typeof ts0 !== 'number' ||
      typeof s !== 'number' ||
      typeof u !== 'number' ||
      typeof h !== 'number'
    ) {
      continue;
    }
    if (
      !Number.isFinite(ts0) ||
      !Number.isFinite(s) ||
      !Number.isFinite(u) ||
      !Number.isFinite(h)
    ) {
      continue;
    }
    const label = sanitizeText(ownField(item, 'label'), MAX_BEACON_LABEL_LEN);
    const beaconRingKey = sanitizeText(ownField(item, 'ringKey'), MAX_GEAR_RING_KEY_LEN);
    const rawRadiusM = ownField(item, 'radiusM');
    const rawDeployedAtTimeS = ownField(item, 'deployedAtTimeS');
    seenBeaconIds.add(id);
    beacons.push({
      id,
      label: label || id,
      ringKey: beaconRingKey || ringKey,
      pos: { ts0, s, u, h },
      radiusM:
        typeof rawRadiusM === 'number' && Number.isFinite(rawRadiusM)
          ? Math.max(1, Math.min(2_500, rawRadiusM))
          : 28,
      deployedAtTimeS:
        typeof rawDeployedAtTimeS === 'number' && Number.isFinite(rawDeployedAtTimeS)
          ? Math.max(0, rawDeployedAtTimeS)
          : 0,
    });
  }

  const rawRepaired = ownField(src, 'repairedTransitSegments');
  const repairedTransitSegments = Array.isArray(rawRepaired)
    ? [
        ...new Set(
          rawRepaired
            .map((s) => sanitizeText(s, MAX_ID_LEN))
            .filter((s): s is string => s.length > 0 && s.includes('|')),
        ),
      ].slice(0, MAX_REPAIRED_TRANSIT_SEGMENTS)
    : [];

  const rawActiveBeaconId = ownField(src, 'activeBeaconId');
  const cleanActiveBeaconId = sanitizeText(rawActiveBeaconId, MAX_ID_LEN);
  const rawRepairedLightMask = ownField(src, 'repairedLightMask');
  const rawNextBeaconSeq = ownField(src, 'nextBeaconSeq');

  return {
    version: GEAR_SNAPSHOT_VERSION,
    ringKey,
    activeLens: activeLens as GearSnapshot['activeLens'],
    equippedSuit: equippedSuit as GearSnapshot['equippedSuit'],
    unlockedLensIds: unlockedLensIds.length > 0 ? unlockedLensIds : ['standard'],
    unlockedSuitTiers: unlockedSuitTiers.length > 0 ? unlockedSuitTiers : ['none'],
    activeBeaconId: cleanActiveBeaconId || null,
    beacons,
    repairedTransitSegments,
    repairedLightMask:
      typeof rawRepairedLightMask === 'number' && Number.isFinite(rawRepairedLightMask)
        ? rawRepairedLightMask >>> 0
        : 0,
    nextBeaconSeq:
      typeof rawNextBeaconSeq === 'number' && Number.isFinite(rawNextBeaconSeq)
        ? Math.min(Number.MAX_SAFE_INTEGER, Math.max(1, Math.trunc(rawNextBeaconSeq)))
        : 1,
  };
}

export interface GearStorageBackend {
  read(ringKey: string): GearSnapshot | null;
  write(ringKey: string, snapshot: GearSnapshot): void;
  readAsync?(ringKey: string): Promise<GearSnapshot | null>;
}

export function createBrowserGearStorage(
  storage?: Pick<Storage, 'getItem' | 'setItem'>,
): GearStorageBackend {
  const ls =
    storage ??
    (() => {
      try {
        return typeof window !== 'undefined' ? window.localStorage : undefined;
      } catch {
        return undefined;
      }
    })();

  const pendingOpfs = new Map<string, string>();
  const activeOpfs = new Set<string>();

  async function writeOpfsOnce(key: string, json: string): Promise<void> {
    let writable: FileSystemWritableFileStream | undefined;
    try {
      const nav = typeof navigator !== 'undefined' ? navigator : undefined;
      const getDir = (
        nav?.storage as { getDirectory?: () => Promise<FileSystemDirectoryHandle> } | undefined
      )?.getDirectory;
      if (typeof getDir !== 'function') return;
      const root = await getDir.call(nav?.storage);
      const handle = await root.getFileHandle(`${key}.json`, { create: true });
      writable = await handle.createWritable();
      await writable.write(json);
      await writable.close();
    } catch {
      if (writable && typeof writable.abort === 'function') {
        try {
          await writable.abort();
        } catch {
          // Ignore abort errors on failed OPFS writes.
        }
      }
      // OPFS is optional best-effort persistence alongside localStorage.
    }
  }

  function scheduleOpfsWrite(key: string, json: string): void {
    pendingOpfs.set(key, json);
    if (activeOpfs.has(key)) return;
    activeOpfs.add(key);
    void (async () => {
      try {
        while (pendingOpfs.has(key)) {
          const nextJson = pendingOpfs.get(key);
          pendingOpfs.delete(key);
          if (nextJson !== undefined) {
            await writeOpfsOnce(key, nextJson);
          }
        }
      } finally {
        activeOpfs.delete(key);
      }
    })();
  }

  async function readOpfs(key: string): Promise<GearSnapshot | null> {
    try {
      const nav = typeof navigator !== 'undefined' ? navigator : undefined;
      const getDir = (
        nav?.storage as { getDirectory?: () => Promise<FileSystemDirectoryHandle> } | undefined
      )?.getDirectory;
      if (typeof getDir !== 'function') return null;
      const root = await getDir.call(nav?.storage);
      const handle = await root.getFileHandle(`${key}.json`, { create: false });
      const file = await handle.getFile();
      const text = await file.text();
      if (!isWithinByteBudget(text)) return null;
      return normalizeGearSnapshot(JSON.parse(text));
    } catch {
      return null;
    }
  }

  return {
    read(ringKey: string): GearSnapshot | null {
      if (!ls) return null;
      try {
        const raw = ls.getItem(gearStorageKey(ringKey));
        if (!raw || !isWithinByteBudget(raw)) return null;
        return normalizeGearSnapshot(JSON.parse(raw));
      } catch {
        return null;
      }
    },
    write(ringKey: string, snapshot: GearSnapshot): void {
      if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return;
      const key = gearStorageKey(ringKey);
      let json: string;
      try {
        json = JSON.stringify(snapshot);
      } catch {
        return;
      }
      if (!isWithinByteBudget(json)) return;
      if (ls) {
        try {
          ls.setItem(key, json);
        } catch {
          // Ignore quota/private-mode storage errors cleanly.
        }
      }
      scheduleOpfsWrite(key, json);
    },
    async readAsync(ringKey: string): Promise<GearSnapshot | null> {
      const key = gearStorageKey(ringKey);
      const opfs = await readOpfs(key);
      if (opfs) return opfs;
      return this.read(ringKey);
    },
  };
}
