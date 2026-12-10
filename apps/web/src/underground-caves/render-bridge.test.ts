import type { RenderPass, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import { collectRenderWorkerBridgeAttachers } from '../workers/render-bridges.ts';
import {
  attachUndergroundCavesRenderBridge,
  createUndergroundCavesSender,
  isUndergroundCavesPortMessage,
  sanitizeUndergroundCavesState,
  type UndergroundCavesPassTaker,
} from './render-bridge.ts';

function createFakeScope(): {
  readonly scope: Pick<WorkerScope, 'addEventListener'>;
  readonly emitMessage: (data: unknown) => void;
} {
  const listeners: Array<(ev: MessageEvent) => void> = [];
  return {
    scope: {
      addEventListener(type, listener) {
        if (type === 'message') {
          listeners.push(listener as unknown as (ev: MessageEvent) => void);
        }
      },
    },
    emitMessage(data: unknown) {
      for (const listener of listeners) {
        listener({ data } as MessageEvent);
      }
    },
  };
}

function createFakeUndergroundPass(onSet?: (s: number | null, e: number) => void): RenderPass &
  UndergroundCavesPassTaker & {
    readonly calls: Array<{ readonly surfaceHeightM: number | null; readonly enclosure: number }>;
  } {
  const calls: Array<{ readonly surfaceHeightM: number | null; readonly enclosure: number }> = [];
  return {
    name: 'underground-caves',
    order: 322,
    calls,
    async init() {},
    setRing() {},
    encode() {},
    destroy() {},
    setCaveContext(surfaceHeightM: number | null, enclosure = 0) {
      calls.push({ surfaceHeightM, enclosure });
      onSet?.(surfaceHeightM, enclosure);
    },
  };
}

function createFakeCavesLightingPass(): RenderPass &
  UndergroundCavesPassTaker & {
    setShafts: () => void;
    readonly calls: Array<{ readonly surfaceHeightM: number | null; readonly enclosure: number }>;
  } {
  const calls: Array<{ readonly surfaceHeightM: number | null; readonly enclosure: number }> = [];
  return {
    name: 'caves-lighting',
    order: 315,
    calls,
    async init() {},
    setRing() {},
    encode() {},
    destroy() {},
    setCaveContext(surfaceHeightM: number | null, enclosure = 0) {
      calls.push({ surfaceHeightM, enclosure });
    },
    setShafts() {},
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

describe('underground-caves render bridge', () => {
  it('auto-discovers attachUndergroundCavesRenderBridge via workers/render-bridges', () => {
    const attachers = collectRenderWorkerBridgeAttachers();
    expect(attachers).toContain(attachUndergroundCavesRenderBridge);
  });

  it('validates port messages and sanitizes non-finite/out-of-range states', () => {
    const ch = new MessageChannel();
    try {
      expect(isUndergroundCavesPortMessage(null)).toBe(false);
      expect(isUndergroundCavesPortMessage({})).toBe(false);
      expect(isUndergroundCavesPortMessage({ __arcwardUndergroundCavesPort: true })).toBe(false);
      expect(
        isUndergroundCavesPortMessage({
          __arcwardUndergroundCavesPort: true,
          port: { close: () => {} },
        }),
      ).toBe(false);
      expect(
        isUndergroundCavesPortMessage({ __arcwardUndergroundCavesPort: true, port: ch.port2 }),
      ).toBe(true);

      expect(sanitizeUndergroundCavesState(null)).toEqual({ surfaceHeightM: null, enclosure: 0 });
      expect(
        sanitizeUndergroundCavesState({
          surfaceHeightM: Number.NaN,
          enclosure: Number.POSITIVE_INFINITY,
        }),
      ).toEqual({ surfaceHeightM: null, enclosure: 0 });
      expect(sanitizeUndergroundCavesState({ surfaceHeightM: 42.5, enclosure: 1.8 })).toEqual({
        surfaceHeightM: 42.5,
        enclosure: 1,
      });
      expect(sanitizeUndergroundCavesState({ surfaceHeightM: -12, enclosure: -0.4 })).toEqual({
        surfaceHeightM: -12,
        enclosure: 0,
      });
    } finally {
      ch.port1.close();
      ch.port2.close();
    }
  });

  it('streams setCaveContext strictly to UndergroundCavesPass, never double-firing on CavesLightingPass', async () => {
    const { scope, emitMessage } = createFakeScope();
    const baseOnPasses = vi.fn();
    const baseOnRing = vi.fn();
    const baseOnInit = vi.fn();
    const hooks = attachUndergroundCavesRenderBridge(scope, {
      onInit: baseOnInit,
      onRing: baseOnRing,
      onPasses: baseOnPasses,
    });

    const specA: RingSpec = ringSpecFromName('amber-cave-bridge').spec;
    const specB: RingSpec = ringSpecFromName('cobalt-cave-bridge').spec;
    const ugPass1 = createFakeUndergroundPass();
    const lightingPass = createFakeCavesLightingPass();

    hooks.onInit?.({} as Parameters<NonNullable<typeof hooks.onInit>>[0]);
    expect(baseOnInit).toHaveBeenCalledTimes(1);

    hooks.onPasses?.([lightingPass, ugPass1], specA);
    expect(baseOnPasses).toHaveBeenCalledTimes(1);
    expect(ugPass1.calls).toEqual([{ surfaceHeightM: null, enclosure: 0 }]);
    expect(lightingPass.calls).toEqual([]);

    const ch = new MessageChannel();
    const sender = createUndergroundCavesSender(ch.port1);
    try {
      emitMessage({ __arcwardUndergroundCavesPort: true, port: ch.port2 });

      // Duplicate identical state is deduplicated on the sender side.
      await sendAndWaitPortMessages(ch.port2, 1, () => {
        sender.send(specA, { surfaceHeightM: 24.5, enclosure: 0.85 });
        sender.send(specA, { surfaceHeightM: 24.5, enclosure: 0.85 });
      });
      expect(ugPass1.calls).toEqual([
        { surfaceHeightM: null, enclosure: 0 },
        { surfaceHeightM: 24.5, enclosure: 0.85 },
      ]);
      expect(lightingPass.calls).toEqual([]);

      // Unmatched ring messages & clears do not overwrite active specA.
      await sendAndWaitPortMessages(ch.port2, 2, () => {
        sender.send(ringKey(specB), { surfaceHeightM: 99, enclosure: 0.5 });
        sender.clear(specB);
      });
      expect(ugPass1.calls).toHaveLength(2);

      // Device recovery (`onPasses` with a recreated pass on same ring) replays active state.
      const ugPass2 = createFakeUndergroundPass();
      hooks.onPasses?.([lightingPass, ugPass2], specA);
      expect(ugPass2.calls).toEqual([{ surfaceHeightM: 24.5, enclosure: 0.85 }]);
      expect(lightingPass.calls).toEqual([]);

      // Ring swap (`onRing`) clears active state and resets passes.
      hooks.onRing?.(specB);
      expect(baseOnRing).toHaveBeenCalledWith(specB);
      expect(ugPass2.calls).toEqual([
        { surfaceHeightM: 24.5, enclosure: 0.85 },
        { surfaceHeightM: null, enclosure: 0 },
      ]);

      // Sender clear + close resets pass cleanly and ignores later calls.
      await sendAndWaitPortMessages(ch.port2, 1, () => {
        sender.send(specB, { surfaceHeightM: 12, enclosure: 0.4 });
      });
      expect(ugPass2.calls[ugPass2.calls.length - 1]).toEqual({
        surfaceHeightM: 12,
        enclosure: 0.4,
      });
      await sendAndWaitPortMessages(ch.port2, 1, () => {
        sender.clear(specB);
      });
      expect(ugPass2.calls[ugPass2.calls.length - 1]).toEqual({
        surfaceHeightM: null,
        enclosure: 0,
      });
      sender.close();
      sender.send(specB, { surfaceHeightM: 5, enclosure: 0.9 });
      sender.clear();
      sender.close();
      await Promise.resolve();
      await new Promise<void>((r) => queueMicrotask(r));
      expect(ugPass2.calls[ugPass2.calls.length - 1]).toEqual({
        surfaceHeightM: null,
        enclosure: 0,
      });
    } finally {
      sender.close();
      ch.port2.close();
    }
  });

  it('rebinds replacement ports, ignores malformed payloads, and logs pass errors via obs', async () => {
    const { scope, emitMessage } = createFakeScope();
    const hooks = attachUndergroundCavesRenderBridge(scope);
    const spec = ringSpecFromName('cave-bridge-errors').spec;

    const throwingPass = createFakeUndergroundPass(() => {
      throw new Error('simulated gpu context loss');
    });
    const healthyPass = createFakeUndergroundPass();

    const ch1 = new MessageChannel();
    const ch2 = new MessageChannel();
    const sender2 = createUndergroundCavesSender(ch2.port1);
    const errSpy = vi.spyOn(obs, 'error').mockImplementation(() => {});
    try {
      hooks.onPasses?.([throwingPass, healthyPass], spec);
      expect(errSpy).toHaveBeenCalledWith(expect.any(Error), {
        kind: 'render.underground-caves.set',
      });
      expect(healthyPass.calls).toEqual([{ surfaceHeightM: null, enclosure: 0 }]);

      emitMessage({ unrelated: true });
      emitMessage({ __arcwardUndergroundCavesPort: true, port: ch1.port2 });
      // Same port rebind is a no-op; different port closes the previous one and binds the new one.
      emitMessage({ __arcwardUndergroundCavesPort: true, port: ch1.port2 });
      emitMessage({ __arcwardUndergroundCavesPort: true, port: ch2.port2 });

      // Malformed payloads are ignored safely without throwing.
      await sendAndWaitPortMessages(ch2.port2, 4, () => {
        ch2.port1.postMessage(null);
        ch2.port1.postMessage({ type: 'setState', ringKey: '', state: {} });
        ch2.port1.postMessage({ type: 'setState', ringKey: ringKey(spec), state: null });
        sender2.send(spec, { surfaceHeightM: 18, enclosure: 0.7 });
      });

      expect(healthyPass.calls[healthyPass.calls.length - 1]).toEqual({
        surfaceHeightM: 18,
        enclosure: 0.7,
      });
    } finally {
      errSpy.mockRestore();
      ch1.port1.close();
      ch1.port2.close();
      sender2.close();
      ch2.port2.close();
    }
  });
});
