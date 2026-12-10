import type { RenderPass, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import { collectRenderWorkerBridgeAttachers } from '../workers/render-bridges.ts';
import {
  computeCaveAcousticCoupling,
  isCavePosOnOptionBWindow,
  probeCaveEnclosure,
  resolveCaveOptionBPairs,
  wrapCaveAbsS,
} from './acoustics.ts';
import {
  attachUndergroundCavesRenderBridge,
  createUndergroundCavesSender,
  isUndergroundCavesPortMessage,
  MAX_UNDERGROUND_CAVES_RING_KEY_CHARS,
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

      // Prototype-inherited state/port messages and malformed RingSpec hooks are guarded cleanly.
      expect(
        isUndergroundCavesPortMessage(
          Object.create({ __arcwardUndergroundCavesPort: true, port: ch2.port2 }),
        ),
      ).toBe(false);
      expect(isUndergroundCavesPortMessage([])).toBe(false);
      expect(
        sanitizeUndergroundCavesState(
          Object.create({ surfaceHeightM: 25, enclosure: 0.9 }) as Partial<{
            surfaceHeightM: number | null;
            enclosure: number;
          }>,
        ),
      ).toEqual({ surfaceHeightM: null, enclosure: 0 });
      expect(() => hooks.onRing?.(null as unknown as RingSpec)).not.toThrow();
      expect(() =>
        hooks.onPasses?.(null as unknown as RenderPass[], null as unknown as RingSpec),
      ).not.toThrow();
    } finally {
      errSpy.mockRestore();
      ch1.port1.close();
      ch1.port2.close();
      sender2.close();
      ch2.port2.close();
    }
  });

  it('excludes O’Neill Option B glass bays and silences wrecked hulks in cave acoustic coupling', () => {
    expect(resolveCaveOptionBPairs({ ends: 'caps', bands: 6, generator: 'oneill-banded-v1' })).toBe(
      3,
    );
    expect(resolveCaveOptionBPairs({ ends: 'caps', bands: 3, generator: 'oneill-banded-v1' })).toBe(
      3,
    );
    expect(
      resolveCaveOptionBPairs({
        ends: 'caps',
        bands: undefined,
        generator: ' ONEILL-BANDED-V1 ',
      }),
    ).toBe(3);
    expect(
      resolveCaveOptionBPairs({ ends: 'caps', bands: Number.NaN, generator: 'oneill-banded-v1' }),
    ).toBe(3);
    expect(resolveCaveOptionBPairs({ ends: 'caps', bands: 1, generator: 'oneill-banded-v1' })).toBe(
      0,
    );
    expect(resolveCaveOptionBPairs({ ends: 'rim', bands: 6, generator: 'oneill-banded-v1' })).toBe(
      0,
    );

    const wrapped = wrapCaveAbsS({ ts0: 1e305, s: 12.5 }, 12_000);
    expect(Number.isFinite(wrapped)).toBe(true);
    expect(wrapped).toBeGreaterThanOrEqual(0);
    expect(wrapped).toBeLessThan(12_000);

    const base = ringSpecFromName('cave-optionb').spec;
    const optionBSpec: RingSpec = {
      ...base,
      ends: 'caps',
      bands: undefined,
      generator: ' ONEILL-BANDED-V1 ',
    };
    const C = optionBSpec.circumferenceM;
    const landPos = { ts0: 0, s: (C / 3) * 0.25, u: 0, h: -15 };
    const glassPos = { ts0: 0, s: (C / 3) * 0.75, u: 0, h: -15 };
    expect(isCavePosOnOptionBWindow(optionBSpec, landPos)).toBe(false);
    expect(isCavePosOnOptionBWindow(optionBSpec, glassPos)).toBe(true);

    // Glass skylight bay has zero subterranean cave reverb/enclosure and skylightFactor = 1.
    const glassState = computeCaveAcousticCoupling({
      spec: optionBSpec,
      pos: glassPos,
      groundH: 0,
      probe: { enclosure: 0.9, ceilingCover: 1, wallCover: 1 },
    });
    expect(glassState.enclosure).toBe(0);
    expect(glassState.caveGain).toBe(0);
    expect(glassState.skylightFactor).toBe(1);

    // Solid land strip subterranean cave still produces rich reverb/enclosure.
    const landState = computeCaveAcousticCoupling({
      spec: optionBSpec,
      pos: landPos,
      groundH: 0,
      probe: { enclosure: 0.9, ceilingCover: 1, wallCover: 1 },
    });
    expect(landState.caveGain).toBeGreaterThan(0.5);
    expect(landState.enclosure).toBeGreaterThan(0.8);

    // Wrecked hulk stays acoustically silent even with default atmosphere density.
    const wreckedState = computeCaveAcousticCoupling({
      spec: { ...base, condition: 'wrecked' },
      pos: landPos,
      groundH: 0,
      probe: { enclosure: 0.9, ceilingCover: 1, wallCover: 1 },
    });
    expect(wreckedState.caveGain).toBe(0);
    expect(wreckedState.dripActivity).toBe(0);

    // Nullish pos/input guards never throw.
    expect(
      probeCaveEnclosure(
        () => 1,
        null as unknown as { ts0: number; s: number; u: number; h: number },
      ),
    ).toEqual({
      enclosure: 0,
      ceilingCover: 0,
      wallCover: 0,
    });
    expect(
      computeCaveAcousticCoupling(
        null as unknown as Parameters<typeof computeCaveAcousticCoupling>[0],
      ).caveGain,
    ).toBe(0);

    // Mixed-case wrecked condition silences acoustics and array spec returns 0 Option B pairs.
    const mixedCaseWrecked = computeCaveAcousticCoupling({
      spec: { ...base, condition: ' WRECKED ' as RingSpec['condition'] },
      pos: landPos,
      groundH: 0,
      probe: { enclosure: 0.9, ceilingCover: 1, wallCover: 1 },
    });
    expect(mixedCaseWrecked.caveGain).toBe(0);
    expect(resolveCaveOptionBPairs([] as never)).toBe(0);
    expect(Number.isFinite(wrapCaveAbsS({ ts0: 1e305, s: 1e308 }, 12_000))).toBe(true);
    expect(wrapCaveAbsS(null, 12_000)).toBe(0);

    // Null pass entries, throwing baseHooks, -0 normalization, and ringKey cap are isolated cleanly.
    const negZero = sanitizeUndergroundCavesState({ surfaceHeightM: -0, enclosure: -0 });
    expect(Object.is(negZero.surfaceHeightM, 0)).toBe(true);
    expect(Object.is(negZero.enclosure, 0)).toBe(true);

    const posted: unknown[] = [];
    const cappedSender = createUndergroundCavesSender({
      postMessage: (m: unknown) => posted.push(m),
      close: () => {},
    } as unknown as MessagePort);
    cappedSender.send('u'.repeat(MAX_UNDERGROUND_CAVES_RING_KEY_CHARS + 1), {
      surfaceHeightM: 10,
      enclosure: 0.5,
    });
    expect(posted.length).toBe(0);
    cappedSender.close();

    const { scope } = createFakeScope();
    const isolatedHooks = attachUndergroundCavesRenderBridge(scope, {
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
    expect(() => isolatedHooks.onInit?.({} as never)).not.toThrow();
    expect(() => isolatedHooks.onRing?.(base)).not.toThrow();
    expect(() =>
      isolatedHooks.onPasses?.([null as never, createFakeUndergroundPass()], base),
    ).not.toThrow();
  });
});
