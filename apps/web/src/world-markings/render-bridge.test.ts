import type { RenderPass, WorkerScope } from '@arcward/core';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import {
  attachWorldMarkingsRenderBridge,
  createWorldMarkingsSender,
  isWorldMarkingsPortMessage,
  MAX_WORLD_MARKING_RENDER_ITEMS,
  sanitizeWorldMarkingRenderItems,
  type WorldMarkingRenderItem,
} from './render-bridge.ts';

function makeItem(id: string): WorldMarkingRenderItem {
  return {
    id,
    pos: { ts0: 1, s: 12, u: 4, h: 2 },
    normal: [0, 0, 1],
    tangent: [1, 0, 0],
    radiusM: 0.6,
    stampId: 'handprint',
    pigment: 'ochre',
    weathering: 0.1,
    sheltered: false,
  };
}

function makeFakePass(): RenderPass & {
  batches: Array<readonly WorldMarkingRenderItem[]>;
  setMarkings(items: readonly WorldMarkingRenderItem[]): void;
} {
  const batches: Array<readonly WorldMarkingRenderItem[]> = [];
  return {
    name: 'world-markings',
    order: 245,
    batches,
    async init() {},
    setRing() {},
    encode() {},
    destroy() {},
    setMarkings(items: readonly WorldMarkingRenderItem[]) {
      batches.push(items);
    },
  };
}

async function sendAndWaitPortMessage(port: MessagePort, emit: () => void): Promise<void> {
  let delivered = false;
  const onMessage = (): void => {
    delivered = true;
  };
  port.addEventListener('message', onMessage, { once: true });
  try {
    emit();
    await vi.waitFor(() => expect(delivered).toBe(true), { interval: 1, timeout: 5_000 });
  } finally {
    port.removeEventListener('message', onMessage);
  }
}

describe('apps/web/world-markings/render-bridge', () => {
  it('validates port handoff messages strictly', () => {
    const ch = new MessageChannel();
    expect(isWorldMarkingsPortMessage({ __arcwardWorldMarkingsPort: true, port: ch.port2 })).toBe(
      true,
    );
    expect(isWorldMarkingsPortMessage({ __arcwardWorldMarkingsPort: true, port: null })).toBe(
      false,
    );
    expect(isWorldMarkingsPortMessage({ v: 1, type: 'init' })).toBe(false);
    expect(isWorldMarkingsPortMessage(null)).toBe(false);
    ch.port1.close();
    ch.port2.close();
  });

  it('relays decal batches over MessagePort, replays on device recovery, and isolates ring switches', async () => {
    const scope = new EventTarget();
    const baseInit = vi.fn();
    const baseRing = vi.fn();
    const basePasses = vi.fn();

    const hooks = attachWorldMarkingsRenderBridge(scope as unknown as WorkerScope, {
      onInit: baseInit,
      onRing: baseRing,
      onPasses: basePasses,
    });

    const specA = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;
    const specB = ringSpecFromName('cobalt-arch', { ringClass: 'ringlet' }).spec;
    const keyA = ringKey(specA);
    const keyB = ringKey(specB);

    const ch = new MessageChannel();
    const sender = createWorldMarkingsSender(ch.port1);
    scope.dispatchEvent(
      new MessageEvent('message', {
        data: { __arcwardWorldMarkingsPort: true, port: ch.port2 },
      }),
    );

    // Send before `onPasses` arrives -> must buffer and replay once passes mount.
    const batchA = [makeItem('m-1')];
    await sendAndWaitPortMessage(ch.port2, () => {
      sender.send(keyA, batchA);
    });

    const pass1 = makeFakePass();
    hooks.onRing?.(specA);
    hooks.onPasses?.([pass1], specA);
    expect(baseRing).toHaveBeenCalledWith(specA);
    expect(basePasses).toHaveBeenCalledWith([pass1], specA);
    expect(pass1.batches.at(-1)).toEqual(batchA);

    // Live update arrives on port -> delivered immediately.
    const batchA2 = [{ ...makeItem('m-1'), ownedByLocal: true }, makeItem('m-2')];
    expect(
      sanitizeWorldMarkingRenderItems([
        { ...makeItem('local'), ownedByLocal: 1 },
        Object.assign(Object.create({ ownedByLocal: true }), makeItem('m-2')),
      ]),
    ).toEqual([makeItem('local'), makeItem('m-2')]);
    await sendAndWaitPortMessage(ch.port2, () => {
      sender.send(keyA, batchA2);
    });
    expect(pass1.batches.at(-1)).toEqual(batchA2);

    // Simulated WebGPU device recovery creates a fresh pass -> latest batch replayed immediately!
    const passRecovered = makeFakePass();
    hooks.onPasses?.([passRecovered], specA);
    expect(passRecovered.batches).toEqual([batchA2]);

    // Ring switch to specB clears pass immediately and drops stale specA updates.
    hooks.onRing?.(specB);
    expect(passRecovered.batches.at(-1)).toEqual([]);

    await sendAndWaitPortMessage(ch.port2, () => {
      sender.send(keyA, [makeItem('stale-a')]);
    });
    expect(passRecovered.batches.at(-1)).toEqual([]);

    const batchB = [makeItem('b-1')];
    await sendAndWaitPortMessage(ch.port2, () => {
      sender.send(keyB, batchB);
    });
    expect(passRecovered.batches.at(-1)).toEqual(batchB);

    // Clear empties pass and cached batch.
    await sendAndWaitPortMessage(ch.port2, () => {
      sender.clear(keyB);
    });
    expect(passRecovered.batches.at(-1)).toEqual([]);

    sender.close();
    ch.port2.close();
  });

  it('ignores duplicate bindPort of the same MessagePort and malformed RingSpec in hooks', async () => {
    const scope = new EventTarget();
    const baseRing = vi.fn();
    const basePasses = vi.fn();
    const hooks = attachWorldMarkingsRenderBridge(scope as unknown as WorkerScope, {
      onRing: baseRing,
      onPasses: basePasses,
    });

    const spec = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;
    const key = ringKey(spec);
    const ch = new MessageChannel();
    const sender = createWorldMarkingsSender(ch.port1);

    scope.dispatchEvent(
      new MessageEvent('message', {
        data: { __arcwardWorldMarkingsPort: true, port: ch.port2 },
      }),
    );
    // Re-posting the same port must not attach a second listener.
    scope.dispatchEvent(
      new MessageEvent('message', {
        data: { __arcwardWorldMarkingsPort: true, port: ch.port2 },
      }),
    );

    const pass = makeFakePass();
    hooks.onRing?.(spec);
    hooks.onPasses?.([pass], spec);
    pass.batches.length = 0;

    await sendAndWaitPortMessage(ch.port2, () => {
      sender.send(key, [makeItem('only-once')]);
    });
    expect(pass.batches).toHaveLength(1);

    // Malformed spec in onRing/onPasses must not throw and must still invoke base hooks.
    const badSpec = null as unknown as typeof spec;
    expect(() => hooks.onRing?.(badSpec)).not.toThrow();
    expect(() => hooks.onPasses?.([pass], badSpec)).not.toThrow();
    expect(baseRing).toHaveBeenCalledWith(badSpec);
    expect(basePasses).toHaveBeenCalledWith([pass], badSpec);

    sender.close();
    ch.port2.close();
  });

  it('rejects array payloads cleanly in isWorldMarkingsPortMessage and message handler', async () => {
    expect(isWorldMarkingsPortMessage([])).toBe(false);
    const scope = new EventTarget();
    const hooks = attachWorldMarkingsRenderBridge(scope as unknown as WorkerScope);
    const ch = new MessageChannel();
    const pass = makeFakePass();
    const spec = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;
    hooks.onPasses?.([pass], spec);
    scope.dispatchEvent(
      new MessageEvent('message', {
        data: { __arcwardWorldMarkingsPort: true, port: ch.port2 },
      }),
    );
    pass.batches.length = 0;
    await sendAndWaitPortMessage(ch.port2, () => {
      ch.port1.postMessage([]);
    });
    expect(pass.batches).toEqual([]);
    ch.port1.close();
    ch.port2.close();
  });

  it('sanitizes boundary items, normalizes vectors, caps count, and blocks prototype-inherited port payloads', () => {
    const ch = new MessageChannel();
    try {
      expect(
        isWorldMarkingsPortMessage(
          Object.create({ __arcwardWorldMarkingsPort: true, port: ch.port2 }),
        ),
      ).toBe(false);
    } finally {
      ch.port1.close();
      ch.port2.close();
    }

    const oversized: unknown[] = Array.from(
      { length: MAX_WORLD_MARKING_RENDER_ITEMS + 10 },
      (_, i) => ({
        ...makeItem(`m-${i}`),
        normal: [0, 3, 4] as const,
        tangent: [5, 0, 0] as const,
        radiusM: 99,
        weathering: -5,
      }),
    );
    oversized[1] = {
      ...makeItem('bad-pos'),
      pos: Object.create({ ts0: 0, s: 1, u: 0, h: 0 }),
    };
    oversized[2] = {
      ...makeItem('bad-stamp'),
      stampId: '__proto__',
    };
    oversized[3] = {
      ...makeItem('zero-normal'),
      normal: [0, 0, 0],
    };

    const clean = sanitizeWorldMarkingRenderItems(oversized);
    expect(clean).toHaveLength(MAX_WORLD_MARKING_RENDER_ITEMS);
    expect(clean[0]?.normal[1]).toBeCloseTo(0.6, 5);
    expect(clean[0]?.normal[2]).toBeCloseTo(0.8, 5);
    expect(clean[0]?.tangent[0]).toBeCloseTo(1, 5);
    expect(clean[0]?.radiusM).toBe(2.5);
    expect(clean[0]?.weathering).toBe(0);
    expect(
      clean.some((m) => m.id === 'bad-pos' || m.id === 'bad-stamp' || m.id === 'zero-normal'),
    ).toBe(false);
  });
});
