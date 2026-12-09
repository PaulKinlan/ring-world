import { describe, expect, it } from 'vitest';
import { IndexedHeap } from './heap.ts';
import { errorText, listen, type PortLike } from './port.ts';
import { SnapshotReader, SnapshotWriter } from './snapshot.ts';

interface Item {
  heapIndex: number;
  key: number;
  seq: number;
}
const less = (a: Item, b: Item) => a.key < b.key || (a.key === b.key && a.seq < b.seq);

describe('IndexedHeap', () => {
  it('pops in key order with ties in insertion order, across updates and removals', () => {
    // A small deterministic LCG so the test needs no Math.random.
    let x = 12345;
    const rand = () => {
      x = (x * 1103515245 + 12345) % 2147483648;
      return x / 2147483648;
    };
    const h = new IndexedHeap<Item>(less);
    const items: Item[] = [];
    for (let i = 0; i < 2000; i++) {
      const it: Item = { heapIndex: -1, key: Math.floor(rand() * 50), seq: i };
      items.push(it);
      h.push(it);
    }
    for (let i = 0; i < 2000; i += 3) {
      const it = items[i] as Item;
      it.key = Math.floor(rand() * 50);
      h.update(it);
    }
    const removed = new Set<Item>();
    for (let i = 1; i < 2000; i += 7) {
      expect(h.remove(items[i] as Item)).toBe(true);
      removed.add(items[i] as Item);
    }
    expect(h.remove(items[1] as Item)).toBe(false);
    const expected = items.filter((i) => !removed.has(i)).sort((a, b) => (less(a, b) ? -1 : 1));
    const got: Item[] = [];
    for (let it = h.pop(); it; it = h.pop()) got.push(it);
    expect(got).toEqual(expected);
    expect(h.size).toBe(0);
  });

  it('treats re-pushing an item already in the heap as an update without duplicating it (#1018)', () => {
    const h = new IndexedHeap<Item>(less);
    const a: Item = { heapIndex: -1, key: 10, seq: 0 };
    const b: Item = { heapIndex: -1, key: 5, seq: 1 };
    h.push(a);
    h.push(b);
    a.key = 1;
    h.push(a);
    expect(h.size).toBe(2);
    expect(h.peek()).toBe(a);
    expect(h.remove(a)).toBe(true);
    expect(h.has(a)).toBe(false);
    expect(h.size).toBe(1);
    expect(h.pop()).toBe(b);
    expect(h.pop()).toBeUndefined();
  });

  it('preserves heapIndex invariants on comparator throw and guards nullish/malformed inputs (#2110)', () => {
    expect(() => new IndexedHeap<Item>(null as unknown as typeof less)).toThrow(RangeError);

    let failAfter = Number.POSITIVE_INFINITY;
    let cmpCalls = 0;
    const h = new IndexedHeap<Item>((a, b) => {
      cmpCalls++;
      if (cmpCalls > failAfter) throw new Error('boom');
      return less(a, b);
    });
    const items: Item[] = [
      { heapIndex: -1, key: 10, seq: 0 },
      { heapIndex: -1, key: 20, seq: 1 },
      { heapIndex: -1, key: 30, seq: 2 },
      { heapIndex: -1, key: 40, seq: 3 },
    ];
    for (const it of items) h.push(it);

    // Trigger a throw mid-sift-up after at least one swap; heap must keep every item unique & indexed.
    const low: Item = { heapIndex: -1, key: 1, seq: 4 };
    failAfter = cmpCalls + 1;
    expect(() => h.push(low)).toThrow('boom');
    failAfter = Number.POSITIVE_INFINITY;

    expect(h.size).toBe(5);
    for (const it of [...items, low]) {
      expect(h.has(it)).toBe(true);
    }
    expect(h.remove(low)).toBe(true);
    expect(h.size).toBe(4);

    // Nullish items do not throw TypeError on has/update/remove and throw RangeError on push.
    expect(h.has(null as unknown as Item)).toBe(false);
    expect(h.remove(null as unknown as Item)).toBe(false);
    expect(() => h.update(null as unknown as Item)).not.toThrow();
    expect(() => h.push(null as unknown as Item)).toThrow(RangeError);
  });

  it('rolls back listen() listener if start() throws and guards errorText() on null-prototype/throwing objects (#2110)', () => {
    const listeners = new Set<(ev: MessageEvent) => void>();
    const badStartPort: PortLike = {
      postMessage() {},
      addEventListener(_t, fn) {
        listeners.add(fn);
      },
      removeEventListener(_t, fn) {
        listeners.delete(fn);
      },
      start() {
        throw new Error('start failed');
      },
    };
    expect(() => listen(badStartPort, () => {})).toThrow('start failed');
    expect(listeners.size).toBe(0);

    expect(() => listen(null as unknown as PortLike, () => {})).toThrow(RangeError);
    expect(() => listen(badStartPort, null as unknown as () => void)).toThrow(RangeError);

    const nullProto = Object.create(null) as unknown;
    expect(typeof errorText(nullProto)).toBe('string');
    const throwingToString = {
      toString() {
        throw new Error('no string');
      },
    };
    expect(typeof errorText(throwingToString)).toBe('string');
  });

  it('guards SnapshotWriter and SnapshotReader against malformed inputs and preserves ArrayBuffer non-shared flag (#2110)', () => {
    const buf = new ArrayBuffer(64);
    expect(() => new SnapshotWriter(buf, null as unknown as { name: 'view' })).toThrow(RangeError);
    expect(() => new SnapshotWriter(null as unknown as ArrayBuffer, { name: 'view' })).toThrow(
      RangeError,
    );
    const w = new SnapshotWriter(buf, { name: 'view' });
    expect(() => w.write(null as unknown as () => void, {})).toThrow(RangeError);

    // Non-buffer source must throw RangeError; plain ArrayBuffer is accepted for in-process callers with shared === false.
    expect(
      () => new SnapshotReader({} as unknown as SharedArrayBuffer, { name: 'view', bytes: 64 }),
    ).toThrow(RangeError);
    expect(
      () => new SnapshotReader(undefined as unknown as null, { name: 'view', bytes: 64 }),
    ).toThrow(RangeError);
    const abReader = new SnapshotReader(buf, { name: 'view', bytes: 64 });
    expect(abReader.shared).toBe(false);
    expect(() => new SnapshotReader(null, null as unknown as { name: 'view'; bytes: 64 })).toThrow(
      RangeError,
    );

    const r = new SnapshotReader(null, { name: 'view', bytes: 64 });
    expect(() => r.read(null as unknown as () => boolean, {})).toThrow(RangeError);
    // Wrong protocol version must always be rejected (not only in DEV).
    expect(
      r.receive({ v: 99 as 1, type: 'snapshot', name: 'view', buffer: new ArrayBuffer(64) }),
    ).toBe(false);
    expect(r.received).toBe(0);
  });
});
