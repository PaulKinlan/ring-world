import { describe, expect, it } from 'vitest';
import { IndexedHeap } from './heap.ts';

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
});
