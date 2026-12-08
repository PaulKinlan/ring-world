import { getDetmathWasmModules } from '@arcward/detmath';
import { describe, expect, it } from 'vitest';
import {
  type DetmathSeedMessage,
  installDetmathSeedListener,
  isDetmathSeedMessage,
  seedWorkerDetmath,
} from './detmath-seed.ts';

describe('detmath worker module seeding (#342)', () => {
  it('posts cached compiled WebAssembly.Module handles and returns the worker', () => {
    const sentA: unknown[] = [];
    const sentB: unknown[] = [];
    const workerA = { postMessage: (m: unknown) => sentA.push(m) };
    const workerB = { postMessage: (m: unknown) => sentB.push(m) };

    expect(seedWorkerDetmath(workerA)).toBe(workerA);
    expect(seedWorkerDetmath(workerB)).toBe(workerB);
    expect(sentA).toHaveLength(1);
    expect(sentB).toHaveLength(1);
    expect(isDetmathSeedMessage(sentA[0])).toBe(true);
    expect(isDetmathSeedMessage(sentB[0])).toBe(true);
    expect((sentA[0] as DetmathSeedMessage).modules).toBe((sentB[0] as DetmathSeedMessage).modules);
  });

  it('swallows postMessage errors so workers fall back to lazy self-compilation', () => {
    const throwingWorker = {
      postMessage() {
        throw new Error('clone unsupported');
      },
    };
    expect(() => seedWorkerDetmath(throwingWorker)).not.toThrow();
  });

  it('rejects malformed or incomplete seed payloads', () => {
    const valid = getDetmathWasmModules();
    expect(isDetmathSeedMessage(null)).toBe(false);
    expect(isDetmathSeedMessage({ type: 'init' })).toBe(false);
    expect(isDetmathSeedMessage({ __arcwardDetmathSeed: true, modules: null })).toBe(false);
    expect(
      isDetmathSeedMessage({ __arcwardDetmathSeed: true, modules: { ...valid, trig: {} } }),
    ).toBe(false);
  });

  it('consumes a valid seed message via MessageChannel and passes subsequent messages through', async () => {
    const ch = new MessageChannel();
    const receivedByWorker: unknown[] = [];
    try {
      installDetmathSeedListener(ch.port2);
      const done = new Promise<void>((resolve) => {
        ch.port2.addEventListener('message', (ev) => {
          receivedByWorker.push(ev.data);
          resolve();
        });
      });
      ch.port2.start();
      seedWorkerDetmath(ch.port1);
      ch.port1.postMessage({ v: 1, type: 'init' });
      await done;
      expect(receivedByWorker).toEqual([{ v: 1, type: 'init' }]);
    } finally {
      ch.port1.close();
      ch.port2.close();
    }
  });

  it('passes through the first message untouched and detaches when unseeded', async () => {
    const ch = new MessageChannel();
    const received: unknown[] = [];
    try {
      installDetmathSeedListener(ch.port2);
      const done = new Promise<void>((resolve) => {
        ch.port2.addEventListener('message', (ev) => {
          received.push(ev.data);
          if (received.length === 2) resolve();
        });
      });
      ch.port2.start();
      ch.port1.postMessage({ v: 1, type: 'init' });
      seedWorkerDetmath(ch.port1);
      await done;
      expect(received[0]).toEqual({ v: 1, type: 'init' });
      expect(isDetmathSeedMessage(received[1])).toBe(true);
    } finally {
      ch.port1.close();
      ch.port2.close();
    }
  });
});
