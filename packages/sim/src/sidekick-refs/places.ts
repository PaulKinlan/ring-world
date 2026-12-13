import type { RingKey, RingPos } from '@arcward/core';
import { isValidPos } from '../atlas/atlas.ts';

/** Copy just the contract fields, never a live pose or an incoming object's extra strings. */
export function position({ ts0, s, u, h }: RingPos): RingPos {
  return { ts0, s, u, h };
}

/** One book per trusted sidekick session. The request never selects a book or a ring. */
export class Places {
  readonly #rings = new Map<RingKey, Map<string, RingPos>>();

  name(key: RingKey, name: string, pos: RingPos): boolean {
    if (
      typeof name !== 'string' ||
      name.length > 48 ||
      !/^[\p{L}\p{N}_-][\p{L}\p{M}\p{N}_ -]*$/u.test(name) ||
      name.endsWith(' ') ||
      !isValidPos(pos)
    )
      return false;
    const places = this.#rings.get(key) ?? new Map<string, RingPos>();
    places.set(name, position(pos));
    this.#rings.set(key, places);
    return true;
  }

  lookup(key: RingKey, name: string): RingPos | undefined {
    const pos = this.#rings.get(key)?.get(name);
    return pos && position(pos);
  }

  list(key: RingKey) {
    return Array.from(this.#rings.get(key) ?? [], ([name, pos]) => ({ name, pos: position(pos) }));
  }

  forget(key: RingKey, name: string): boolean {
    const places = this.#rings.get(key);
    if (!places?.delete(name)) return false;
    if (!places.size) this.#rings.delete(key);
    return true;
  }
}
