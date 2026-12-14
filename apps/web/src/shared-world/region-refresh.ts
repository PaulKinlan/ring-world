import type { SharedEditChunkCoord } from '../shared-edits/types.ts';
import { isBoundedRegionCoord, regionKey, type SharedWorldRegionCoord } from './types.ts';

export type EditTarget = SharedEditChunkCoord | SharedWorldRegionCoord;

// Separate cursor namespaces: a chunk snapshot says nothing about edits in
// other chunks, even in the same region. Never use a path from a notice.
export function editReadPath(target: EditTarget): string | null {
  if ('rs' in target) {
    return isBoundedRegionCoord(target.rs) && isBoundedRegionCoord(target.ru)
      ? `region/${target.rs}/${target.ru}`
      : null;
  }
  const { chunkX, chunkY, chunkZ } = target;
  return [chunkX, chunkY, chunkZ].every(isBoundedRegionCoord)
    ? `${chunkX}/${chunkY}/${chunkZ}`
    : null;
}

export interface EditPage {
  applied: number;
  nextSeq: number;
  hasMore?: boolean;
}

export async function readEditPages(
  read: () => Promise<EditPage>,
  current: () => boolean,
): Promise<void> {
  let last = 0;
  for (let page = 0; page < 10 && current(); page++) {
    const { hasMore, nextSeq } = await read();
    if (!hasMore || nextSeq <= last) return;
    last = nextSeq;
  }
}

type Store = 'ops' | 'edits' | 'echo';
type Region = SharedWorldRegionCoord & { ringKey: string };
export type ShardEvent = Region &
  (
    | { type: 'link'; open: boolean }
    | { type: 'region_changed'; stores: readonly Store[]; seq: number }
  );

function parseRegionChange(region: Region, raw: unknown): ShardEvent | null {
  if (!raw || typeof raw !== 'object') return null;
  const { type, rs, ru, stores, seq } = raw as Record<string, unknown>;
  if (
    type !== 'region_changed' ||
    rs !== region.rs ||
    ru !== region.ru ||
    typeof seq !== 'number' ||
    !Number.isSafeInteger(seq) ||
    seq <= 0 ||
    !Array.isArray(stores) ||
    !stores.length ||
    stores.length > 3 ||
    !stores.every((s) => s === 'ops' || s === 'edits' || s === 'echo')
  )
    return null;
  return { ...region, type, stores, seq };
}

// Keep the links owned by one presence client together. A stopped worker proxy
// unsubscribes before the worker's close events can arrive, so close locally too.
export class ShardRelay {
  readonly #links = new Map<string, Region>();
  readonly #send: (event: ShardEvent) => void;

  constructor(send: (event: ShardEvent) => void = (event) => regionRefresh.receive(event)) {
    this.#send = send;
  }

  receive(event: ShardEvent): void {
    if (event.type === 'link') {
      const key = address(event.ringKey, event);
      if (event.open) this.#links.set(key, event);
      else if (!this.#links.delete(key)) return;
    }
    this.#send(event);
  }

  link(ringKey: string, coord: SharedWorldRegionCoord, open: boolean): void {
    this.receive({ ...coord, ringKey, type: 'link', open });
  }

  change(ringKey: string, coord: SharedWorldRegionCoord, raw: unknown): boolean {
    const event = parseRegionChange({ ...coord, ringKey }, raw);
    if (!event) return false;
    this.receive(event);
    return true;
  }

  clear(): void {
    for (const region of this.#links.values())
      this.receive({ ...region, type: 'link', open: false });
  }
}

// A cursor belongs to the store reader (possibly inside the net worker), never
// to the socket. Its seq is a maximum across unrelated sequences, not an ack.
export class ReadCursors extends Map<string, number> {
  since(key: string): number {
    return this.get(key) ?? 0;
  }
  advance(key: string, seq: number): void {
    const next = Math.max(this.since(key), seq);
    this.delete(key); // touch for LRU eviction
    this.set(key, next);
  }
  prune(max: number, active: readonly SharedWorldRegionCoord[]): void {
    if (this.size <= max) return;
    const pinned = new Set(active.map(regionKey));
    for (const key of this.keys()) {
      if (this.size <= max) break;
      if (!pinned.has(key)) this.delete(key);
    }
  }
}

export const FALLBACK_MS = 60_000;
interface Reader {
  store: Store;
  interval: number;
  ring: () => string;
  targets: () => readonly SharedWorldRegionCoord[];
  pull: (coord: SharedWorldRegionCoord) => Promise<unknown>;
  maintain?: () => void;
}

function address(ring: string, coord: SharedWorldRegionCoord): string {
  return `${ring}/${regionKey(coord)}`;
}

interface Subscription {
  deadlines: Map<string, number>;
  inFlight: Set<string>;
  dirty: Set<string>;
}

// One page clock, including when the HTTP reader is a worker proxy. Check
// targets again at dispatch: a border crossing can retire a pending notice.
class RegionRefresh {
  readonly #readers = new Map<Reader, Subscription>();
  readonly #links = new Set<string>();
  readonly #batches = new Map<
    string,
    { stores: Set<Store>; timer: ReturnType<typeof setTimeout> }
  >();
  #timer?: ReturnType<typeof setTimeout>;
  #maintenanceAt = 0;

  register(reader: Reader): () => void {
    this.#readers.set(reader, { deadlines: new Map(), inFlight: new Set(), dirty: new Set() });
    this.#schedule();
    return () => {
      this.#readers.delete(reader);
      if (!this.#readers.size) {
        for (const batch of this.#batches.values()) clearTimeout(batch.timer);
        this.#batches.clear();
        this.#maintenanceAt = 0;
      }
      this.#schedule();
    };
  }

  receive(event: ShardEvent): void {
    const key = address(event.ringKey, event);
    if (event.type === 'link') {
      if (event.open) this.#links.add(key);
      else this.#links.delete(key);
      this.#schedule();
      if (!event.open) return;
    }
    if (!this.#readers.size) return;
    let batch = this.#batches.get(key);
    if (!batch) {
      const stores = new Set<Store>();
      const timer = setTimeout(() => {
        this.#batches.delete(key);
        for (const reader of this.#readers.keys()) {
          if (!stores.has(reader.store) || reader.ring() !== event.ringKey) continue;
          const target = reader.targets().find((c) => c.rs === event.rs && c.ru === event.ru);
          if (target) this.#pull(reader, key, target);
        }
      }, 250);
      batch = { stores, timer };
      this.#batches.set(key, batch);
    }
    // Cover the gap between the last HTTP snapshot and (re)subscription.
    if (event.type === 'link') batch.stores.add('ops').add('edits').add('echo');
    else for (const store of event.stores) batch.stores.add(store);
  }

  #pull(reader: Reader, key: string, coord: SharedWorldRegionCoord): void {
    const sub = this.#readers.get(reader);
    if (!sub) return;
    if (sub.inFlight.has(key)) {
      // A notice during a slow read may describe a later commit. Queue one
      // follow-up without racing two responses against the same cursor.
      sub.dirty.add(key);
      return;
    }
    sub.inFlight.add(key);
    const finish = () => {
      sub.inFlight.delete(key);
      if (!sub.dirty.delete(key) || this.#readers.get(reader) !== sub) return;
      const current = reader.targets().find((c) => address(reader.ring(), c) === key);
      if (current) this.#pull(reader, key, current);
    };
    // The clients report failures through their own status and backoff paths.
    void reader.pull(coord).then(finish, finish);
  }

  #schedule(tick = false): void {
    clearTimeout(this.#timer);
    if (!this.#readers.size) return;
    const now = Date.now();
    const maintain = tick && now >= this.#maintenanceAt;
    if (!this.#maintenanceAt || maintain) this.#maintenanceAt = now + 1000;
    let next = this.#maintenanceAt;
    for (const [reader, { deadlines }] of this.#readers) {
      // Maintain position and outgoing retries even while all links are open.
      if (maintain) reader.maintain?.();
      const active = new Set<string>();
      for (const coord of reader.targets()) {
        const key = address(reader.ring(), coord);
        if (this.#links.has(key)) continue;
        active.add(key);
        let deadline = deadlines.get(key) ?? now + reader.interval;
        if (tick && deadline <= now) {
          deadline = now + reader.interval;
          this.#pull(reader, key, coord);
        }
        deadlines.set(key, deadline);
        next = Math.min(next, deadline);
      }
      for (const key of deadlines.keys()) if (!active.has(key)) deadlines.delete(key);
    }
    this.#timer = setTimeout(() => this.#schedule(true), Math.max(0, next - now));
  }
}

export const regionRefresh = new RegionRefresh();
