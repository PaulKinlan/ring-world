// A binary min-heap that knows where each item sits, so an item can be re-keyed or
// removed in O(log n). Used by the job pool's queue. Items carry their own index.

export interface HeapItem {
  heapIndex: number;
}

export class IndexedHeap<T extends HeapItem> {
  readonly #items: T[] = [];
  readonly #less: (a: T, b: T) => boolean;

  /** `less(a, b)` is true when `a` must come out before `b`. */
  constructor(less: (a: T, b: T) => boolean) {
    if (typeof less !== 'function') {
      throw new RangeError('IndexedHeap: comparator must be a function');
    }
    this.#less = less;
  }

  get size(): number {
    return this.#items.length;
  }

  peek(): T | undefined {
    return this.#items[0];
  }

  push(item: T): void {
    if (!item || typeof item !== 'object') {
      throw new RangeError('IndexedHeap.push: item must be an object');
    }
    if (this.has(item)) {
      this.update(item);
      return;
    }
    item.heapIndex = this.#items.length;
    this.#items.push(item);
    this.#up(item.heapIndex);
  }

  pop(): T | undefined {
    const top = this.#items[0];
    if (top) this.remove(top);
    return top;
  }

  /** Call after changing the item's key. */
  update(item: T): void {
    if (!this.has(item)) return;
    this.#up(item.heapIndex);
    this.#down(item.heapIndex);
  }

  has(item: T): boolean {
    if (!item || typeof item !== 'object') return false;
    const i = item.heapIndex;
    return Number.isInteger(i) && i >= 0 && i < this.#items.length && this.#items[i] === item;
  }

  remove(item: T): boolean {
    if (!this.has(item)) return false;
    const i = item.heapIndex;
    const last = this.#items.pop() as T;
    item.heapIndex = -1;
    if (last !== item) {
      this.#items[i] = last;
      last.heapIndex = i;
      this.#up(i);
      this.#down(last.heapIndex);
    }
    return true;
  }

  #up(i: number): void {
    const items = this.#items;
    const item = items[i] as T;
    try {
      while (i > 0) {
        const p = (i - 1) >> 1;
        const parent = items[p] as T;
        if (!this.#less(item, parent)) break;
        items[i] = parent;
        parent.heapIndex = i;
        i = p;
      }
    } finally {
      items[i] = item;
      item.heapIndex = i;
    }
  }

  #down(i: number): void {
    const items = this.#items;
    const n = items.length;
    const item = items[i] as T;
    try {
      for (;;) {
        const l = 2 * i + 1;
        if (l >= n) break;
        const r = l + 1;
        let c = l;
        if (r < n && this.#less(items[r] as T, items[l] as T)) c = r;
        const child = items[c] as T;
        if (!this.#less(child, item)) break;
        items[i] = child;
        child.heapIndex = i;
        i = c;
      }
    } finally {
      items[i] = item;
      item.heapIndex = i;
    }
  }
}
