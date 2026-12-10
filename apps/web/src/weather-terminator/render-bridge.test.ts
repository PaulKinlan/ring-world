import type { RenderPass, WorkerScope } from '@arcward/core';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import {
  collectRenderWorkerBridgeAttachers,
  composeRenderWorkerBridges,
} from '../workers/render-bridges.ts';
import {
  attachTerminatorWeatherRenderBridge,
  createTerminatorWeatherSender,
  isTerminatorWeatherPortMessage,
  sanitizeRepairedMask,
  TERMINATOR_WEATHER_PORT_FLAG,
} from './render-bridge.ts';

function makeFakePass(opts?: { readonly throwOnSet?: boolean }): RenderPass & {
  readonly masks: number[];
  setRepairedMask(mask: number): void;
} {
  const masks: number[] = [];
  return {
    name: 'weather-terminator',
    order: 325,
    masks,
    async init() {},
    setRing() {},
    encode() {},
    destroy() {},
    setRepairedMask(mask: number) {
      if (opts?.throwOnSet) {
        throw new Error('boom');
      }
      masks.push(mask);
    },
  };
}

async function sendAndWaitPortMessages(
  port: MessagePort,
  expectedCount: number,
  emit: () => void,
): Promise<void> {
  let delivered = 0;
  const onMessage = (): void => {
    delivered++;
  };
  port.addEventListener('message', onMessage);
  try {
    emit();
    await vi.waitFor(() => expect(delivered).toBeGreaterThanOrEqual(expectedCount), {
      interval: 1,
      timeout: 5_000,
    });
  } finally {
    port.removeEventListener('message', onMessage);
  }
}

describe('apps/web/weather-terminator/render-bridge', () => {
  it('is auto-discovered by workers/render-bridges without editing workers/render.ts', () => {
    const attachers = collectRenderWorkerBridgeAttachers();
    expect(attachers).toContain(attachTerminatorWeatherRenderBridge);

    const scope = new EventTarget();
    const onPasses = vi.fn();
    const composed = composeRenderWorkerBridges(scope as unknown as WorkerScope, { onPasses });
    const spec = ringSpecFromName('amber-reach', { ringClass: 'small' }).spec;
    const pass = makeFakePass();
    composed.onPasses?.([pass], spec);
    expect(onPasses).toHaveBeenCalledTimes(1);
    expect(pass.masks).toEqual([0]);
  });

  it('validates port handoff messages and sanitizes repaired bitmasks strictly', () => {
    const ch = new MessageChannel();
    expect(
      isTerminatorWeatherPortMessage({ [TERMINATOR_WEATHER_PORT_FLAG]: true, port: ch.port2 }),
    ).toBe(true);
    expect(
      isTerminatorWeatherPortMessage({ [TERMINATOR_WEATHER_PORT_FLAG]: true, port: null }),
    ).toBe(false);
    expect(isTerminatorWeatherPortMessage({ v: 1, type: 'init' })).toBe(false);
    expect(isTerminatorWeatherPortMessage(null)).toBe(false);
    ch.port1.close();
    ch.port2.close();

    expect(sanitizeRepairedMask(0b10101)).toBe(0b10101);
    expect(sanitizeRepairedMask(-1)).toBe(0xffff_ffff);
    expect(sanitizeRepairedMask(Number.NaN)).toBe(0);
    expect(sanitizeRepairedMask(Number.POSITIVE_INFINITY)).toBe(0);
    expect(sanitizeRepairedMask('12')).toBe(0);
  });

  it('remains inert when no terminator-weather pass or port is active and chains baseHooks', () => {
    const scope = new EventTarget();
    const baseHooks = {
      onInit: vi.fn(),
      onRing: vi.fn(),
      onPasses: vi.fn(),
    };
    const hooks = attachTerminatorWeatherRenderBridge(scope as unknown as WorkerScope, baseHooks);
    const unrelatedPass: RenderPass = {
      name: 'sky',
      order: 10,
      async init() {},
      setRing() {},
      encode() {},
      destroy() {},
    };
    const spec = ringSpecFromName('amber-reach', { ringClass: 'small' }).spec;

    hooks.onInit?.({} as Parameters<NonNullable<typeof hooks.onInit>>[0]);
    hooks.onPasses?.([unrelatedPass], spec);
    hooks.onRing?.(spec);

    expect(baseHooks.onInit).toHaveBeenCalledTimes(1);
    expect(baseHooks.onPasses).toHaveBeenCalledTimes(1);
    expect(baseHooks.onRing).toHaveBeenCalledTimes(1);
  });

  it('replays pre-init repairedMask on onPasses, isolates across ring swaps, survives recovery, and clears safely', async () => {
    const scope = new EventTarget();
    const hooks = attachTerminatorWeatherRenderBridge(scope as unknown as WorkerScope, {});
    const specA = ringSpecFromName('amber-reach', { ringClass: 'small' }).spec;
    const specB = ringSpecFromName('verdant-halo', { ringClass: 'small' }).spec;
    const keyA = ringKey(specA);
    const keyB = ringKey(specB);

    const ch1 = new MessageChannel();
    const sender = createTerminatorWeatherSender(ch1.port1);
    scope.dispatchEvent(
      Object.assign(new Event('message'), {
        data: { [TERMINATOR_WEATHER_PORT_FLAG]: true, port: ch1.port2 },
      }),
    );

    // Pre-init mask arrives before onPasses discovers TerminatorWeatherPass -> replayed once passes attach.
    await sendAndWaitPortMessages(ch1.port2, 1, () => {
      sender.send(keyA, 0b0010_1101);
    });

    const pass1 = makeFakePass();
    hooks.onPasses?.([pass1], specA);
    expect(pass1.masks).toEqual([0b0010_1101]);

    // Malformed / non-finite / wrong-ring messages must never corrupt active pass mask.
    await sendAndWaitPortMessages(ch1.port2, 5, () => {
      ch1.port1.postMessage(null);
      ch1.port1.postMessage({ type: 'setRepairedMask', ringKey: keyA, repairedMask: Number.NaN });
      ch1.port1.postMessage({ type: 'setRepairedMask', ringKey: '', repairedMask: 15 });
      ch1.port1.postMessage({ type: 'setRepairedMask', ringKey: keyB, repairedMask: 7 });
      ch1.port1.postMessage({ type: 'clear', ringKey: 123 });
    });
    expect(pass1.masks).toEqual([0b0010_1101]);

    // Live update on active ring updates immediately.
    await sendAndWaitPortMessages(ch1.port2, 1, () => {
      sender.send(keyA, 0b1111_0000);
    });
    expect(pass1.masks).toEqual([0b0010_1101, 0b1111_0000]);

    // Device recovery calls onPasses with a fresh pass -> replays latest mask for active ring.
    const pass2 = makeFakePass();
    hooks.onPasses?.([pass2], specA);
    expect(pass2.masks).toEqual([0b1111_0000]);

    // Switching ring resets to 0 cleanly when latestMask belongs to specA.
    hooks.onRing?.(specB);
    expect(pass2.masks).toEqual([0b1111_0000, 0]);

    // Sending mask for specB applies, and clear(specB) resets back to 0.
    await sendAndWaitPortMessages(ch1.port2, 1, () => {
      sender.send(keyB, 0b0101);
    });
    expect(pass2.masks).toEqual([0b1111_0000, 0, 0b0101]);

    await sendAndWaitPortMessages(ch1.port2, 1, () => {
      sender.clear(keyB);
    });
    expect(pass2.masks).toEqual([0b1111_0000, 0, 0b0101, 0]);

    // Replacing the port closes the previous port without dropping active passes, and throwing pass is isolated.
    const ch2 = new MessageChannel();
    const sender2 = createTerminatorWeatherSender(ch2.port1);
    scope.dispatchEvent(
      Object.assign(new Event('message'), {
        data: { [TERMINATOR_WEATHER_PORT_FLAG]: true, port: ch2.port2 },
      }),
    );
    const throwingPass = makeFakePass({ throwOnSet: true });
    hooks.onPasses?.([throwingPass, pass2], specB);
    await sendAndWaitPortMessages(ch2.port2, 1, () => {
      sender2.send(keyB, 0b1010);
    });
    expect(pass2.masks).toContain(0b1010);

    sender.close();
    sender.send(keyA, 1);
    sender2.close();
    ch2.port2.close();
  });

  it('rejects prototype-polluted port/payload messages and isolates null passes & throwing baseHooks', async () => {
    const { MAX_TERMINATOR_RING_KEY_CHARS } = await import('./render-bridge.ts');
    const ch = new MessageChannel();
    try {
      expect(
        isTerminatorWeatherPortMessage(
          Object.create({ [TERMINATOR_WEATHER_PORT_FLAG]: true, port: ch.port2 }),
        ),
      ).toBe(false);
      expect(
        isTerminatorWeatherPortMessage({ [TERMINATOR_WEATHER_PORT_FLAG]: true, port: [] }),
      ).toBe(false);

      const scope = new EventTarget();
      const hooks = attachTerminatorWeatherRenderBridge(scope as unknown as WorkerScope, {
        onInit: () => {
          throw new Error('init boom');
        },
        onRing: () => {
          throw new Error('ring boom');
        },
        onPasses: () => {
          throw new Error('passes boom');
        },
      });
      const spec = ringSpecFromName('amber-reach', { ringClass: 'small' }).spec;
      const pass = makeFakePass();
      expect(() =>
        hooks.onInit?.({} as Parameters<NonNullable<typeof hooks.onInit>>[0]),
      ).not.toThrow();
      expect(() => hooks.onPasses?.([null as unknown as RenderPass, pass], spec)).not.toThrow();
      expect(() =>
        hooks.onRing?.(null as unknown as Parameters<NonNullable<typeof hooks.onRing>>[0]),
      ).not.toThrow();

      // Oversized ringKey is ignored by sender.
      const posted: unknown[] = [];
      const sender = createTerminatorWeatherSender({
        postMessage: (m: unknown) => posted.push(m),
        close: () => {},
      } as unknown as MessagePort);
      sender.send('k'.repeat(MAX_TERMINATOR_RING_KEY_CHARS + 1), 1);
      expect(posted).toHaveLength(0);
    } finally {
      ch.port1.close();
      ch.port2.close();
    }
  });
});
