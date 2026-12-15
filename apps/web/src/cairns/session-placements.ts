import type { RingCairnLog } from '@arcward/sim';

// Imported authors can default to 'local'. Only objects produced by a placement
// in this session qualify, including when replayed over a late store load.
export class SessionPlacements {
  readonly #records = new WeakSet<object>();

  has(record: object): boolean {
    return this.#records.has(record);
  }

  remember(log: RingCairnLog, placed: { readonly id: string }): void {
    // applyPlace returns a clone. Use its key only to find the just-written object.
    for (const record of log.valuesUnsafe()) {
      if (record.id === placed.id) {
        this.#records.add(record);
        return;
      }
    }
  }

  replay(from: RingCairnLog, into: RingCairnLog, circumferenceM: number): void {
    for (const c of from.valuesUnsafe()) {
      const { cairn } = into.applyPlace(
        c.pos,
        c.kind,
        c.phrase,
        c.createdSimS,
        circumferenceM,
        c.author,
      );
      if (this.has(c)) this.remember(into, cairn);
    }
  }
}
