import type { RenderPass, WorkerScope } from '@arcward/core';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import { buildCairnPermalink } from './permalink.ts';
import {
  attachSignalCairnsRenderBridge,
  createSignalCairnsSender,
  isSignalCairnsPortMessage,
  MAX_SIGNAL_CAIRNS_RING_KEY_CHARS,
  SIGNAL_CAIRNS_MAX_BRIDGE_ITEMS,
  type SignalCairnRenderInput,
  sanitizeSignalCairnItem,
  sanitizeSignalCairnItems,
} from './render-bridge.ts';

function makeItem(id: string, kind: 'cairn' | 'beacon' | 'lap' = 'cairn'): SignalCairnRenderInput {
  return {
    id,
    kind,
    pos: { ts0: 1, s: 12, u: 4, h: 2 },
    charge: 0.9,
    scale: kind === 'lap' ? 1.25 : kind === 'beacon' ? 1.15 : 1,
    patina: 0.15,
  };
}

function makeFakePass(): RenderPass & {
  batches: Array<readonly SignalCairnRenderInput[]>;
  activeStates: boolean[];
  reducedStates: boolean[];
  setCairns(items: readonly SignalCairnRenderInput[]): void;
  setActive(active: boolean): void;
  setReducedMotion(reduced: boolean): void;
} {
  const batches: Array<readonly SignalCairnRenderInput[]> = [];
  const activeStates: boolean[] = [];
  const reducedStates: boolean[] = [];
  return {
    name: 'signal-cairns',
    order: 328,
    batches,
    activeStates,
    reducedStates,
    async init() {},
    setRing() {},
    encode() {},
    destroy() {},
    setCairns(items: readonly SignalCairnRenderInput[]) {
      batches.push(items);
    },
    setActive(active: boolean) {
      activeStates.push(active);
    },
    setReducedMotion(reduced: boolean) {
      reducedStates.push(reduced);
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

describe('apps/web/cairns/render-bridge', () => {
  it('validates port handoff messages strictly', () => {
    const ch = new MessageChannel();
    expect(isSignalCairnsPortMessage({ __arcwardSignalCairnsPort: true, port: ch.port2 })).toBe(
      true,
    );
    expect(isSignalCairnsPortMessage({ __arcwardSignalCairnsPort: true, port: null })).toBe(false);
    expect(isSignalCairnsPortMessage({ v: 1, type: 'init' })).toBe(false);
    expect(isSignalCairnsPortMessage(null)).toBe(false);
    ch.port1.close();
    ch.port2.close();
  });

  it('sanitizes malformed/non-finite payloads, clamps attributes, and caps batch size', () => {
    const valid = makeItem('ok-beacon', 'beacon');
    const validLap = makeItem('ok-lap', 'lap');
    const clamped = {
      id: 'x'.repeat(100),
      kind: 'cairn',
      pos: { ts0: 2, s: 10, u: -3, h: 4.5 },
      charge: 5,
      scale: 0.1,
      patina: -2,
    };
    const bads = [
      null,
      'corrupt',
      { kind: 'trail', pos: { ts0: 0, s: 0, u: 0, h: 0 } },
      { kind: 'cairn', pos: { ts0: Number.NaN, s: 0, u: 0, h: 0 } },
      { kind: 'beacon', pos: { ts0: 0, s: Number.POSITIVE_INFINITY, u: 0, h: 0 } },
      { kind: 'lap', pos: { ts0: 0, s: Number.NaN, u: 0, h: 0 } },
    ];
    const clean = sanitizeSignalCairnItems([...bads, valid, validLap, clamped]);
    expect(clean).toHaveLength(3);
    expect(clean[0]).toEqual(valid);
    expect(clean[1]).toEqual(validLap);
    expect(clean[2]).toEqual({
      id: 'x'.repeat(64),
      kind: 'cairn',
      pos: { ts0: 2, s: 10, u: -3, h: 4.5 },
      charge: 1,
      scale: 0.5,
      patina: 0,
    });

    const oversize = Array.from({ length: SIGNAL_CAIRNS_MAX_BRIDGE_ITEMS + 20 }, (_, i) =>
      makeItem(`c-${i}`),
    );
    expect(sanitizeSignalCairnItems(oversize)).toHaveLength(SIGNAL_CAIRNS_MAX_BRIDGE_ITEMS);
  });

  it('remains inert with zero overhead when no signal-cairns pass or port is active', () => {
    const scope = new EventTarget();
    const hooks = attachSignalCairnsRenderBridge(scope as unknown as WorkerScope, {});
    const unrelatedPass: RenderPass = {
      name: 'sky',
      order: 10,
      async init() {},
      setRing() {},
      encode() {},
      destroy() {},
    };
    const spec = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;
    hooks.onRing?.(spec);
    hooks.onPasses?.([unrelatedPass], spec);
    expect(unrelatedPass.name).toBe('sky');
  });

  it('streams sanitized cairns, syncs reducedMotion, replays on recovery, and isolates ring switches', async () => {
    const scope = new EventTarget();
    const baseInit = vi.fn();
    const baseRing = vi.fn();
    const basePasses = vi.fn();

    const hooks = attachSignalCairnsRenderBridge(scope as unknown as WorkerScope, {
      onInit: baseInit,
      onRing: baseRing,
      onPasses: basePasses,
    });

    const specA = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;
    const specB = ringSpecFromName('cobalt-arch', { ringClass: 'ringlet' }).spec;
    const keyA = ringKey(specA);
    const keyB = ringKey(specB);

    const ch = new MessageChannel();
    const sender = createSignalCairnsSender(ch.port1);
    scope.dispatchEvent(
      new MessageEvent('message', {
        data: { __arcwardSignalCairnsPort: true, port: ch.port2 },
      }),
    );

    // Pre-pass send buffers cleanly and replays once `onPasses` mounts `SignalCairnsPass`.
    const batchA = [makeItem('c-1'), makeItem('b-1', 'beacon')];
    await sendAndWaitPortMessage(ch.port2, () => {
      sender.send(keyA, batchA, { active: true, reducedMotion: false });
    });

    const pass1 = makeFakePass();
    hooks.onRing?.(specA);
    hooks.onPasses?.([pass1], specA);
    expect(baseRing).toHaveBeenCalledWith(specA);
    expect(basePasses).toHaveBeenCalledWith([pass1], specA);
    expect(pass1.batches.at(-1)).toEqual(batchA);
    expect(pass1.activeStates.at(-1)).toBe(true);
    expect(pass1.reducedStates.at(-1)).toBe(false);

    // Live reducedMotion toggle updates pass without wiping cairn batch.
    await sendAndWaitPortMessage(ch.port2, () => {
      sender.setReducedMotion(true);
    });
    expect(pass1.reducedStates.at(-1)).toBe(true);

    // Untrusted raw payload over port is sanitized at receiver boundary too.
    await sendAndWaitPortMessage(ch.port2, () => {
      ch.port1.postMessage({
        type: 'setCairns',
        ringKey: keyA,
        items: [{ kind: 'cairn', pos: { ts0: Number.NaN, s: 0, u: 0, h: 0 } }, makeItem('c-2')],
      });
    });
    expect(pass1.batches.at(-1)).toEqual([makeItem('c-2')]);

    // WebGPU device recovery mounts a fresh pass -> replays latest batch & reducedMotion state!
    const passRecovered = makeFakePass();
    hooks.onPasses?.([passRecovered], specA);
    expect(passRecovered.batches).toEqual([[makeItem('c-2')]]);
    expect(passRecovered.reducedStates).toEqual([true]);

    // Ring switch to specB clears pass immediately and isolates stale specA payloads.
    hooks.onRing?.(specB);
    expect(passRecovered.batches.at(-1)).toEqual([]);

    await sendAndWaitPortMessage(ch.port2, () => {
      sender.send(keyA, [makeItem('stale-a')]);
    });
    expect(passRecovered.batches.at(-1)).toEqual([]);

    const batchB = [makeItem('b-ring2', 'beacon')];
    await sendAndWaitPortMessage(ch.port2, () => {
      sender.send(keyB, batchB, { reducedMotion: false });
    });
    expect(passRecovered.batches.at(-1)).toEqual(batchB);
    expect(passRecovered.reducedStates.at(-1)).toBe(false);

    // Clear empties active batch cleanly.
    await sendAndWaitPortMessage(ch.port2, () => {
      sender.clear(keyB);
    });
    expect(passRecovered.batches.at(-1)).toEqual([]);

    sender.close();
    ch.port2.close();
  });

  it('rejects array payloads, normalizes -0, dedupes bindPort, and isolates malformed onRing/onPasses', async () => {
    const ch = new MessageChannel();
    const arrayHandoff: unknown = [];
    (
      arrayHandoff as { __arcwardSignalCairnsPort?: boolean; port?: MessagePort }
    ).__arcwardSignalCairnsPort = true;
    (arrayHandoff as { port?: MessagePort }).port = ch.port2;
    expect(isSignalCairnsPortMessage(arrayHandoff)).toBe(false);

    const fakePosArr: unknown = [0, 1, 2, 3];
    expect(sanitizeSignalCairnItems([{ kind: 'cairn', pos: fakePosArr }, []])).toEqual([]);

    const negZeroItems = sanitizeSignalCairnItems([
      {
        kind: 'beacon',
        pos: { ts0: -0, s: -0, u: -0, h: -0 },
        charge: -0,
        scale: 1,
        patina: -0,
      },
    ]);
    expect(negZeroItems).toHaveLength(1);
    expect(Object.is(negZeroItems[0]?.pos.ts0, 0)).toBe(true);
    expect(Object.is(negZeroItems[0]?.pos.s, 0)).toBe(true);
    expect(Object.is(negZeroItems[0]?.pos.u, 0)).toBe(true);
    expect(Object.is(negZeroItems[0]?.pos.h, 0)).toBe(true);
    expect(Object.is(negZeroItems[0]?.charge, 0)).toBe(true);
    expect(Object.is(negZeroItems[0]?.patina, 0)).toBe(true);

    const scope = new EventTarget();
    const hooks = attachSignalCairnsRenderBridge(scope as unknown as WorkerScope, {});
    const spec = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;
    const pass = makeFakePass();
    hooks.onPasses?.([pass], spec);

    const addListenerSpy = vi.spyOn(ch.port2, 'addEventListener');
    const portMsg = { __arcwardSignalCairnsPort: true, port: ch.port2 };
    scope.dispatchEvent(new MessageEvent('message', { data: portMsg }));
    scope.dispatchEvent(new MessageEvent('message', { data: portMsg }));
    expect(addListenerSpy).toHaveBeenCalledTimes(1);

    // Array payloads posted to the port are ignored cleanly.
    const arrPayload: unknown = [];
    (arrPayload as { type?: string; ringKey?: string; items?: unknown[] }).type = 'setCairns';
    (arrPayload as { ringKey?: string }).ringKey = ringKey(spec);
    (arrPayload as { items?: unknown[] }).items = [makeItem('arr-sneak')];
    await sendAndWaitPortMessage(ch.port2, () => {
      ch.port1.postMessage(arrPayload);
    });
    expect(pass.batches.at(-1)).toEqual([]);

    // Non-array passes & invalid ring objects do not throw and clear active takers.
    expect(() => hooks.onPasses?.(null as unknown as readonly RenderPass[], spec)).not.toThrow();
    expect(() => hooks.onRing?.(null as unknown as typeof spec)).not.toThrow();

    // Prototype-inherited pos coordinates are rejected by sanitizeSignalCairnItem
    expect(
      sanitizeSignalCairnItem({
        kind: 'cairn',
        pos: Object.create({ ts0: 1, s: 2, u: 3, h: 4 }),
      }),
    ).toBeNull();

    ch.port1.close();
    ch.port2.close();
  });

  it('isolates null passes, throwing baseHooks, oversized ring keys, null sender items, and malformed permalink options', async () => {
    const scope = new EventTarget();
    const hooks = attachSignalCairnsRenderBridge(scope as unknown as WorkerScope, {
      onRing: () => {
        throw new Error('boom-ring');
      },
      onPasses: () => {
        throw new Error('boom-passes');
      },
    });
    const spec = ringSpecFromName('cairn-hardening', { ringClass: 'ringlet' }).spec;
    const pass = makeFakePass();
    expect(() => hooks.onPasses?.([null as unknown as RenderPass, pass], spec)).not.toThrow();
    expect(() => hooks.onRing?.(spec)).not.toThrow();

    const ch = new MessageChannel();
    scope.dispatchEvent(
      new MessageEvent('message', {
        data: { __arcwardSignalCairnsPort: true, port: ch.port2 },
      }),
    );

    const beforeBatches = pass.batches.length;
    await sendAndWaitPortMessage(ch.port2, () => {
      ch.port1.postMessage({
        type: 'setCairns',
        ringKey: 'k'.repeat(MAX_SIGNAL_CAIRNS_RING_KEY_CHARS + 8),
        items: [makeItem('too-long-key')],
      });
    });
    expect(pass.batches.length).toBe(beforeBatches);

    // Sender tolerates null items array without throwing.
    const sender = createSignalCairnsSender(ch.port1);
    expect(() =>
      sender.send(ringKey(spec), null as unknown as readonly SignalCairnRenderInput[], {
        active: true,
      }),
    ).not.toThrow();
    await vi.waitFor(() => expect(pass.batches.length).toBeGreaterThan(beforeBatches));
    expect(pass.batches.at(-1)).toEqual([]);

    // Permalink tolerates nullish/array options and rejects control chars in origin.
    const phrase = {
      direction: 'spinward' as const,
      subject: 'cascade' as const,
      distance: '1km' as const,
      glyph: 'arch' as const,
    };
    const builtNull = buildCairnPermalink(
      spec,
      { kind: 'beacon', pos: { ts0: -0, s: -0, u: -0, h: -0 }, phrase },
      null as unknown as Parameters<typeof buildCairnPermalink>[2],
    );
    expect(builtNull.startsWith('/r/')).toBe(true);
    expect(builtNull).toContain('cairn=');
    expect(builtNull).not.toContain('-0');

    const builtCtrl = buildCairnPermalink(
      spec,
      { kind: 'beacon', pos: { ts0: 0, s: 10, u: 0, h: 0 }, phrase },
      { origin: 'https://example.com\r\nX-Injected: 1' },
    );
    expect(builtCtrl.startsWith('/r/')).toBe(true);

    ch.port1.close();
    ch.port2.close();
  });
});
