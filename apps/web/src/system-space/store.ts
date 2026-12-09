// Private localStorage catalog tracking discovered rings and star systems for
// `?flags=system-space` (`UNIVERSE_CHART_EVENT`, docs/design/29-leaving-the-ring.md).
import type { RingSpec } from '@arcward/core';
import type { UniverseSystemEntry } from '@arcward/ui';

export const UNIVERSE_STORE_KEY = 'arcward.universe.v1';
export const MAX_DISCOVERED_SYSTEMS = 32;

const STARTER_SYSTEMS: readonly UniverseSystemEntry[] = [
  {
    id: 'pale-span',
    name: 'Pale Span',
    starClass: 'yellow',
    ringClass: 'great',
    xNorm: 0.28,
    yNorm: 0.42,
    distanceLy: 0,
    gateLinked: true,
    discovered: true,
    address: '/r/pale-span?class=great',
  },
  {
    id: 'iron-veil',
    name: 'Iron Veil',
    starClass: 'orange',
    ringClass: 'great',
    xNorm: 0.44,
    yNorm: 0.29,
    distanceLy: 14.2,
    gateLinked: true,
    discovered: true,
    address: '/r/iron-veil?class=great',
  },
  {
    id: 'amber-hollow',
    name: 'Amber Hollow',
    starClass: 'yellow',
    ringClass: 'orbital',
    xNorm: 0.58,
    yNorm: 0.61,
    distanceLy: 28.5,
    gateLinked: true,
    discovered: true,
    address: '/r/amber-hollow?class=orbital',
  },
  {
    id: 'silver-arch',
    name: 'Silver Arch',
    starClass: 'white',
    ringClass: 'tuned',
    xNorm: 0.72,
    yNorm: 0.37,
    distanceLy: 41.8,
    gateLinked: true,
    discovered: true,
    address: '/r/silver-arch?class=tuned',
  },
  {
    id: 'salt-reef',
    name: 'Salt Reef',
    starClass: 'red',
    ringClass: 'small',
    xNorm: 0.81,
    yNorm: 0.68,
    distanceLy: 63.4,
    gateLinked: false,
    discovered: true,
    address: '/r/salt-reef?class=small',
  },
] as const;

export interface UniverseStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function hashName(name: string): number {
  let h = 0x811c_9dc5;
  for (let i = 0; i < name.length; i++) {
    h = Math.imul(h ^ name.charCodeAt(i), 0x0100_0193) >>> 0;
  }
  return h >>> 0;
}

function formatRingTitle(slug: string): string {
  return slug
    .split('-')
    .filter((p) => p.length > 0)
    .map((p) => (p[0] ? `${p[0].toUpperCase()}${p.slice(1)}` : p))
    .join(' ');
}

function sanitizeEntry(raw: unknown): UniverseSystemEntry | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || r.id.length > 80) return null;
  const id = r.id.trim();
  if (id.length === 0) return null;
  if (typeof r.name !== 'string' || r.name.length > 80) return null;
  const name = r.name.trim();
  if (name.length === 0) return null;
  const starClass = typeof r.starClass === 'string' ? r.starClass.trim() : '';
  const ringClass = typeof r.ringClass === 'string' ? r.ringClass.trim() : '';
  return {
    id,
    name,
    starClass: starClass || 'yellow',
    ringClass: ringClass || 'great',
    xNorm:
      typeof r.xNorm === 'number' && Number.isFinite(r.xNorm)
        ? Math.max(0.08, Math.min(0.92, r.xNorm))
        : 0.5,
    yNorm:
      typeof r.yNorm === 'number' && Number.isFinite(r.yNorm)
        ? Math.max(0.08, Math.min(0.92, r.yNorm))
        : 0.5,
    distanceLy:
      typeof r.distanceLy === 'number' && Number.isFinite(r.distanceLy) && r.distanceLy >= 0
        ? r.distanceLy
        : 0,
    gateLinked: Boolean(r.gateLinked),
    discovered: Boolean(r.discovered),
    address:
      typeof r.address === 'string' && r.address.startsWith('/r/')
        ? r.address
        : `/r/${encodeURIComponent(id)}`,
  };
}

export class DiscoveredUniverseStore {
  readonly #storage: UniverseStorage | null;
  #entries: UniverseSystemEntry[];

  constructor(storage: UniverseStorage | null = null) {
    this.#storage = storage;
    this.#entries = this.#load();
  }

  #load(): UniverseSystemEntry[] {
    const out = new Map<string, UniverseSystemEntry>();
    for (const s of STARTER_SYSTEMS) out.set(s.id, s);

    if (this.#storage) {
      try {
        const raw = this.#storage.getItem(UNIVERSE_STORE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw) as unknown;
          if (Array.isArray(parsed)) {
            for (const item of parsed) {
              const clean = sanitizeEntry(item);
              if (clean) out.set(clean.id, clean);
            }
          }
        }
      } catch {
        // Ignore corrupt private storage without breaking boot.
      }
    }
    return Array.from(out.values()).slice(0, MAX_DISCOVERED_SYSTEMS);
  }

  #save(): void {
    if (!this.#storage) return;
    try {
      this.#storage.setItem(UNIVERSE_STORE_KEY, JSON.stringify(this.#entries));
    } catch {
      // Ignore quota/storage errors safely.
    }
  }

  list(): readonly UniverseSystemEntry[] {
    return this.#entries;
  }

  find(systemId: string): UniverseSystemEntry | null {
    if (typeof systemId !== 'string' || systemId.length === 0) return null;
    for (let i = 0; i < this.#entries.length; i++) {
      const e = this.#entries[i];
      if (e && e.id === systemId) return e;
    }
    return null;
  }

  registerRing(spec: RingSpec): UniverseSystemEntry {
    const rawName =
      spec && typeof spec === 'object' && typeof spec.name === 'string' ? spec.name.trim() : '';
    const safeName = rawName || 'unknown-ring';
    const existing = this.find(safeName);
    if (existing) return existing;

    const h = hashName(safeName);
    const starClass =
      spec && typeof spec === 'object' && typeof spec.star?.starClass === 'string'
        ? spec.star.starClass
        : 'yellow';
    const ringClass =
      spec && typeof spec === 'object' && typeof spec.ringClass === 'string'
        ? spec.ringClass
        : 'great';
    const entry: UniverseSystemEntry = {
      id: safeName,
      name: formatRingTitle(safeName) || safeName,
      starClass,
      ringClass,
      xNorm: 0.14 + ((h & 0xffff) / 0xffff) * 0.72,
      yNorm: 0.14 + (((h >>> 16) & 0xffff) / 0xffff) * 0.72,
      distanceLy: Math.round(((h % 950) / 10 + 5) * 10) / 10,
      gateLinked: true,
      discovered: true,
      address: `/r/${encodeURIComponent(safeName)}?class=${encodeURIComponent(ringClass)}`,
    };
    const next = [...this.#entries, entry];
    this.#entries =
      next.length > MAX_DISCOVERED_SYSTEMS
        ? next.slice(next.length - MAX_DISCOVERED_SYSTEMS)
        : next;
    this.#save();
    return entry;
  }
}
