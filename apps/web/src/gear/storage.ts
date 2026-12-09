// Storage helpers for `?flags=gear` (`arcward.gear.v1.<ringKey>`, localStorage + async OPFS).
import { GEAR_SNAPSHOT_VERSION, type GearSnapshot, MAX_DEPLOYED_BEACONS } from '@arcward/sim';

export const GEAR_STORAGE_PREFIX = 'arcward.gear.v1.';

export function gearStorageKey(ringKey: string): string {
  const safe = ringKey.replace(/[^a-z0-9:_-]/gi, '_');
  return `${GEAR_STORAGE_PREFIX}${safe || 'default'}`;
}

export function gearRingKey(
  spec: { ringClass: string; seed: string | bigint } | undefined,
): string {
  if (!spec) return 'no-ring';
  return `${spec.ringClass}:${String(spec.seed)}`;
}

export function normalizeGearSnapshot(raw: unknown): GearSnapshot | null {
  if (!raw || typeof raw !== 'object') return null;
  const src = raw as Record<string, unknown>;
  if (src.version !== GEAR_SNAPSHOT_VERSION) return null;
  if (typeof src.ringKey !== 'string' || !src.ringKey.trim()) return null;
  if (typeof src.activeLens !== 'string' || typeof src.equippedSuit !== 'string') return null;

  const unlockedLensIds = Array.isArray(src.unlockedLensIds)
    ? [
        ...new Set(
          src.unlockedLensIds.filter(
            (x): x is GearSnapshot['unlockedLensIds'][number] => typeof x === 'string',
          ),
        ),
      ]
    : (['standard'] as const);
  const unlockedSuitTiers = Array.isArray(src.unlockedSuitTiers)
    ? [
        ...new Set(
          src.unlockedSuitTiers.filter(
            (x): x is GearSnapshot['unlockedSuitTiers'][number] => typeof x === 'string',
          ),
        ),
      ]
    : (['none'] as const);

  const rawBeacons = Array.isArray(src.beacons) ? src.beacons : [];
  const beacons: GearSnapshot['beacons'][number][] = [];
  const seenBeaconIds = new Set<string>();
  for (const b of rawBeacons) {
    if (beacons.length >= MAX_DEPLOYED_BEACONS) break;
    if (!b || typeof b !== 'object') continue;
    const item = b as Record<string, unknown>;
    if (typeof item.id !== 'string' || !item.id.trim()) continue;
    const id = item.id.trim();
    if (seenBeaconIds.has(id)) continue;
    const pos = item.pos as Record<string, unknown> | undefined;
    if (
      !pos ||
      typeof pos !== 'object' ||
      typeof pos.ts0 !== 'number' ||
      typeof pos.s !== 'number' ||
      typeof pos.u !== 'number' ||
      typeof pos.h !== 'number'
    ) {
      continue;
    }
    if (
      !Number.isFinite(pos.ts0) ||
      !Number.isFinite(pos.s) ||
      !Number.isFinite(pos.u) ||
      !Number.isFinite(pos.h)
    ) {
      continue;
    }
    seenBeaconIds.add(id);
    beacons.push({
      id,
      label: typeof item.label === 'string' && item.label.trim() ? item.label.trim() : id,
      ringKey: typeof item.ringKey === 'string' ? item.ringKey : src.ringKey,
      pos: { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h },
      radiusM:
        typeof item.radiusM === 'number' && Number.isFinite(item.radiusM)
          ? Math.max(1, item.radiusM)
          : 28,
      deployedAtTimeS:
        typeof item.deployedAtTimeS === 'number' && Number.isFinite(item.deployedAtTimeS)
          ? Math.max(0, item.deployedAtTimeS)
          : 0,
    });
  }

  const repairedTransitSegments = Array.isArray(src.repairedTransitSegments)
    ? [
        ...new Set(
          src.repairedTransitSegments.filter(
            (s): s is string => typeof s === 'string' && s.includes('|'),
          ),
        ),
      ]
    : [];

  return {
    version: GEAR_SNAPSHOT_VERSION,
    ringKey: src.ringKey,
    activeLens: src.activeLens as GearSnapshot['activeLens'],
    equippedSuit: src.equippedSuit as GearSnapshot['equippedSuit'],
    unlockedLensIds: unlockedLensIds.length > 0 ? unlockedLensIds : ['standard'],
    unlockedSuitTiers: unlockedSuitTiers.length > 0 ? unlockedSuitTiers : ['none'],
    activeBeaconId: typeof src.activeBeaconId === 'string' ? src.activeBeaconId : null,
    beacons,
    repairedTransitSegments,
    repairedLightMask:
      typeof src.repairedLightMask === 'number' && Number.isFinite(src.repairedLightMask)
        ? src.repairedLightMask >>> 0
        : 0,
    nextBeaconSeq:
      typeof src.nextBeaconSeq === 'number' && Number.isFinite(src.nextBeaconSeq)
        ? Math.min(Number.MAX_SAFE_INTEGER, Math.max(1, Math.trunc(src.nextBeaconSeq)))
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
      return normalizeGearSnapshot(JSON.parse(await file.text()));
    } catch {
      return null;
    }
  }

  return {
    read(ringKey: string): GearSnapshot | null {
      if (!ls) return null;
      try {
        const raw = ls.getItem(gearStorageKey(ringKey));
        if (!raw) return null;
        return normalizeGearSnapshot(JSON.parse(raw));
      } catch {
        return null;
      }
    },
    write(ringKey: string, snapshot: GearSnapshot): void {
      const key = gearStorageKey(ringKey);
      let json: string;
      try {
        json = JSON.stringify(snapshot);
      } catch {
        return;
      }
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
