import { regionKey, type SharedWorldRegionCoord } from './types.ts';

type Store = 'ops' | 'edits' | 'echo';
type Region = SharedWorldRegionCoord & { ringKey: string };
export type ShardEvent = Region &
  (
    | { type: 'link'; open: boolean }
    | { type: 'region_changed'; stores: readonly Store[]; seq: number }
  );

export function parseRegionChange(region: Region, raw: unknown): ShardEvent | null {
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

// One page clock, including when the HTTP reader is a worker proxy. Check
// targets again at dispatch: a border crossing can retire a pending notice.
class RegionRefresh {
  readonly #readers = new Set<Reader>();
  readonly #links = new Set<string>();
  readonly #batches = new Map<
    string,
    { stores: Set<Store>; timer: ReturnType<typeof setTimeout> }
  >();
  readonly #due = new Map<Reader, Map<string, number>>();
  readonly #busy = new Map<Reader, Set<string>>();
  #timer?: ReturnType<typeof setTimeout>;
  #maintenanceAt = 0;

  register(reader: Reader): () => void {
    this.#readers.add(reader);
    this.#due.set(reader, new Map());
    this.#busy.set(reader, new Set());
    this.#schedule();
    return () => {
      this.#readers.delete(reader);
      this.#due.delete(reader);
      this.#busy.delete(reader);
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
        for (const reader of this.#readers) {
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
    const busy = this.#busy.get(reader);
    if (!busy) return;
    if (busy.has(key)) {
      // A notice during a slow read may describe a later commit. Queue one
      // follow-up without racing two responses against the same cursor.
      this.#due.get(reader)?.set(key, 0);
      return;
    }
    busy.add(key);
    void reader.pull(coord).finally(() => {
      busy.delete(key);
      const due = this.#due.get(reader);
      if (due?.get(key) !== 0) return;
      due.delete(key);
      if (
        address(reader.ring(), coord) === key &&
        reader.targets().some((c) => regionKey(c) === regionKey(coord))
      ) {
        this.#pull(reader, key, coord);
      }
      this.#schedule();
    });
  }

  #schedule(tick = false): void {
    clearTimeout(this.#timer);
    if (!this.#readers.size) return;
    const now = Date.now();
    const maintain = tick && now >= this.#maintenanceAt;
    if (!this.#maintenanceAt || maintain) this.#maintenanceAt = now + 1000;
    let next = this.#maintenanceAt;
    for (const reader of this.#readers) {
      if (maintain) reader.maintain?.();
      const due = this.#due.get(reader);
      if (!due) continue;
      const active = new Set<string>();
      for (const coord of reader.targets()) {
        const key = address(reader.ring(), coord);
        active.add(key);
        if (due.get(key) === 0) continue;
        if (this.#links.has(key)) {
          due.delete(key);
          continue;
        }
        let deadline = due.get(key) ?? now + reader.interval;
        if (tick && deadline <= now) {
          deadline = now + reader.interval;
          due.set(key, deadline);
          this.#pull(reader, key, coord);
        } else due.set(key, deadline);
        next = Math.min(next, deadline);
      }
      for (const key of due.keys()) if (!active.has(key)) due.delete(key);
    }
    this.#timer = setTimeout(() => this.#schedule(true), Math.max(0, next - now));
  }
}

export const regionRefresh = new RegionRefresh();
