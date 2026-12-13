// Runs twice: cross-origin isolated (shared memory) and not (copies over a port).

import {
  emptyViewState,
  readConsistent,
  readView,
  type SnapshotViews,
  VIEW_SNAPSHOT_BYTES,
  writeView,
} from '@arcward/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSnapshotBuffer, isShared, SnapshotReader, SnapshotWriter } from './index.ts';
import { STRESS_BYTES, STRESS_COUNT, STRESS_FIRST, type ToWriter } from './test-workers/types.ts';

const workers: Worker[] = [];
afterEach(() => {
  for (const w of workers.splice(0)) w.terminate();
});

/** Reads the stress layout into `out`; out[STRESS_COUNT] is the stored checksum. */
function readStress(v: SnapshotViews, out: Uint32Array): boolean {
  return readConsistent(v, () => {
    for (let i = 0; i <= STRESS_COUNT; i++) out[i] = v.u32[STRESS_FIRST + i] ?? 0;
  });
}
/** True when `out` is one whole write: copies agree with each other and with the checksum. */
function whole(out: Uint32Array): boolean {
  const x0 = out[0] as number;
  let sum = 0;
  for (let i = 0; i < STRESS_COUNT; i++) {
    const x = out[i] as number;
    if (x !== (x0 + i) >>> 0) return false;
    sum = (sum + x) >>> 0;
  }
  return sum === out[STRESS_COUNT];
}

describe(`snapshots (crossOriginIsolated: ${globalThis.crossOriginIsolated})`, () => {
  it('uses shared memory exactly when the page is cross-origin isolated', () => {
    const { shared, buffer } = createSnapshotBuffer(64);
    expect(shared).toBe(globalThis.crossOriginIsolated);
    expect(isShared(buffer)).toBe(shared);
  });

  it('round-trips a view snapshot through the same API either way', async () => {
    const { shared, buffer } = createSnapshotBuffer(VIEW_SNAPSHOT_BYTES);
    const { port1, port2 } = new MessageChannel();
    const w = new SnapshotWriter(buffer, { name: 'view', ports: [port1] });
    const r = new SnapshotReader(shared ? (buffer as SharedArrayBuffer) : null, {
      name: 'view',
      bytes: VIEW_SNAPSHOT_BYTES,
    });
    r.listen(port2);
    const state = { ...emptyViewState(), tick: 9, s: 12.5, u: -3.25, timeS: 100 };
    w.write(writeView, state);
    if (!shared) await new Promise((res) => setTimeout(res, 20));
    const out = emptyViewState();
    expect(r.read(readView, out)).toBe(true);
    expect(out).toMatchObject({ tick: 9, s: 12.5, u: -3.25, timeS: 100 });
    expect(r.sequence()).toBe(2);
  });

  it('ignores copies in shared mode and copies of the wrong size and reports via onError (#5505)', () => {
    const sab = globalThis.crossOriginIsolated ? new SharedArrayBuffer(64) : null;
    const errors: Error[] = [];
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const r = new SnapshotReader(sab, {
        name: 'view',
        bytes: 64,
        onError(err) {
          errors.push(err);
        },
      });
      const copy = new ArrayBuffer(64);
      new Uint8Array(copy).fill(1);
      r.receive({ v: 1, type: 'snapshot', name: 'view', buffer: copy });
      expect(new Uint8Array(r.views.buffer)[10]).toBe(sab ? 0 : 1);
      const before = r.received;
      expect(r.receive({ v: 1, type: 'snapshot', name: 'view', buffer: new ArrayBuffer(32) })).toBe(
        !!sab,
      );
      expect(r.received).toBe(before);
      // Mismatched protocol versions are always rejected, even in shared mode (#2110).
      expect(r.receive({ v: 99 as 1, type: 'snapshot', name: 'view', buffer: copy })).toBe(false);
      expect(r.received).toBe(before);
      expect(errors.map((e) => e.message)).toEqual(
        sab
          ? ['snapshot copy without v: 1']
          : ['snapshot copy of the wrong size', 'snapshot copy without v: 1'],
      );
      expect(errSpy).not.toHaveBeenCalled();
      // Non-buffer source throws RangeError; plain ArrayBuffer is accepted with shared === false (#2110).
      expect(
        () => new SnapshotReader({} as unknown as SharedArrayBuffer, { name: 'view', bytes: 64 }),
      ).toThrow(RangeError);
      expect(new SnapshotReader(copy, { name: 'view', bytes: 64 }).shared).toBe(false);
    } finally {
      errSpy.mockRestore();
    }
  });

  it('never shows a torn write under a writer running flat out in a worker', async () => {
    const { shared, buffer } = createSnapshotBuffer(STRESS_BYTES);
    const worker = new Worker(new URL('./test-workers/writer.worker.ts', import.meta.url), {
      type: 'module',
    });
    workers.push(worker);
    const messages: { started?: boolean; writes?: number }[] = [];
    const next = () =>
      new Promise<{ started?: boolean; writes?: number }>((resolve) => {
        worker.onmessage = (ev) => resolve(ev.data);
      });
    const out = new Uint32Array(STRESS_COUNT + 1);
    let good = 0;
    let torn = 0;
    let distinct = 0;
    let last = -1;

    if (shared) {
      const reader = new SnapshotReader(buffer as SharedArrayBuffer, {
        name: 'view',
        bytes: STRESS_BYTES,
      });
      const started = next();
      // The writer runs until it is terminated below. On a busy CI machine the worker can
      // be starved for most of a short window (seen: 10 distinct values in 300 ms), so the
      // reader keeps going until it has seen plenty of distinct snapshots, and gives up
      // only at ten times the usual window (AGENTS.md rule 9).
      worker.postMessage({ buffer, durationMs: 10_000, maxWrites: 1e12 } satisfies ToWriter);
      messages.push(await started);
      const t0 = Date.now();
      const enough = () => distinct > 200 && Date.now() - t0 >= 300;
      while (!enough() && Date.now() - t0 < 3000) {
        if (!reader.read(readStress, out)) continue;
        if (out[0] === 0 && out[STRESS_COUNT] === 0) continue; // before the first write
        if (whole(out)) good++;
        else torn++;
        if (out[0] !== last) {
          distinct++;
          last = out[0] as number;
        }
      }
      worker.terminate(); // it never reports a write count on this path
      messages.push({});
    } else {
      const reader = new SnapshotReader(null, { name: 'view', bytes: STRESS_BYTES });
      const { port1, port2 } = new MessageChannel();
      port2.onmessage = (ev) => {
        reader.receive(ev.data);
        if (!reader.read(readStress, out)) return;
        if (whole(out)) good++;
        else torn++;
        if (out[0] !== last) {
          distinct++;
          last = out[0] as number;
        }
      };
      const started = next();
      worker.postMessage(
        { buffer, port: port1, durationMs: 2000, maxWrites: 5000 } satisfies ToWriter,
        [port1],
      );
      messages.push(await started);
      const done = await next();
      messages.push(done);
      const t0 = Date.now();
      while (reader.received < (done.writes ?? 0) && Date.now() - t0 < 5000)
        await new Promise((res) => setTimeout(res, 5));
      expect(reader.received).toBe(done.writes);
    }
    console.log(
      `[snapshot stress, shared=${shared}] writes=${messages[1]?.writes ?? 'n/a'} reads=${good} torn=${torn} distinct=${distinct}`,
    );
    expect(torn).toBe(0);
    expect(good).toBeGreaterThan(100);
    expect(distinct).toBeGreaterThan(10);
  });
});
