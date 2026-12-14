import { ECHO_AUDIBLE_RANGE_M } from '@arcward/audio';
import type { RenderPass, WorkerScope } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import {
  A11Y_SETTINGS_CHANGE_EVENT,
  ECHO_STONES_EVENT,
  type EchoStonesPanelDetail,
} from '@arcward/ui';
import { describe, expect, it, vi } from 'vitest';
import type { App, AppOptions } from '../app.ts';
import echoStonesFlag, { ECHO_STONES_FLAG } from '../flags/echo-stones.ts';
import { configureDeclarativeBoot } from '../skeleton/flag-helpers.ts';
import {
  collectRenderWorkerBridgeAttachers,
  composeRenderWorkerBridges,
} from '../workers/render-bridges.ts';
import {
  attachEchoStonesRenderBridge,
  createEchoStonesSender,
  dispatchEchoStonePulse,
  ECHO_STONE_PULSE_EVENT,
  type EchoStoneRenderItem,
  type EchoStonesPassTaker,
  hashEchoStoneId,
  isEchoStonesPortMessage,
  MAX_VISIBLE_ECHO_STONES,
  sanitizeEchoStoneRenderItems,
} from './render-bridge.ts';
import { attachEchoStonesRenderRelay, echoStonesDetailToRenderItems } from './render-relay.ts';

function makeFakeWorkerScope() {
  const listeners = new Set<(ev: MessageEvent) => void>();
  const scope = {
    addEventListener(type: string, fn: (ev: MessageEvent) => void) {
      if (type === 'message') {
        listeners.add(fn);
      }
    },
  } as unknown as Pick<WorkerScope, 'addEventListener'>;
  const dispatchMessage = (data: unknown) => {
    const ev = { data } as MessageEvent;
    for (const fn of [...listeners]) fn(ev);
  };
  return { scope, dispatchMessage };
}

function makeFakePass(): RenderPass &
  EchoStonesPassTaker & {
    batches: (readonly EchoStoneRenderItem[] | null)[];
    reducedValues: boolean[];
  } {
  const batches: (readonly EchoStoneRenderItem[] | null)[] = [];
  const reducedValues: boolean[] = [];
  return {
    name: 'echo-stones',
    order: 248,
    batches,
    reducedValues,
    async init() {},
    setRing() {},
    encode() {},
    destroy() {},
    setEchoStones(items) {
      batches.push(items);
    },
    setReducedMotion(reduced) {
      reducedValues.push(reduced);
    },
  };
}

class FakeDoc extends EventTarget {
  documentElement = {
    dataset: {} as Record<string, string>,
    classList: { contains: () => false },
  };
  activeElement: Element | null = null;
  querySelector(): Element | null {
    return null;
  }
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

describe('web/echo-stones/render-bridge', () => {
  const ringA = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;
  const ringB = ringSpecFromName('obsidian-hollow', { ringClass: 'ringlet' }).spec;
  const ringAKey = ringKey(ringA);
  const ringBKey = ringKey(ringB);

  it('auto-discovers echo-stones bridge via render-bridges registry and stays dormant on bare /', () => {
    const { scope, dispatchMessage } = makeFakeWorkerScope();
    const attachers = collectRenderWorkerBridgeAttachers();
    expect(attachers.some((fn) => fn.name === 'attachEchoStonesRenderBridge')).toBe(true);

    const baseOnRing = vi.fn();
    const baseOnPasses = vi.fn();
    const hooks = composeRenderWorkerBridges(scope, {
      onRing: baseOnRing,
      onPasses: baseOnPasses,
    });

    const unrelatedPass = {
      name: 'sky',
      order: 10,
      init: vi.fn(async () => {}),
      setRing: vi.fn(),
      encode: vi.fn(),
      destroy: vi.fn(),
    } satisfies RenderPass;

    dispatchMessage({ type: 'other', payload: 123 });
    hooks.onRing?.(ringA);
    hooks.onPasses?.([unrelatedPass], ringA);
    expect(baseOnRing).toHaveBeenCalledWith(ringA);
    expect(baseOnPasses).toHaveBeenCalledWith([unrelatedPass], ringA);
  });

  it('sanitizes boundary MessagePort payloads strictly', () => {
    expect(isEchoStonesPortMessage(null)).toBe(false);
    expect(isEchoStonesPortMessage({ __arcwardEchoStonesPort: true, port: {} })).toBe(false);

    const ch = new MessageChannel();
    try {
      expect(isEchoStonesPortMessage({ __arcwardEchoStonesPort: true, port: ch.port2 })).toBe(true);
      // Inherited prototype fields and array payloads must fail the boundary guard.
      expect(
        isEchoStonesPortMessage(Object.create({ __arcwardEchoStonesPort: true, port: ch.port2 })),
      ).toBe(false);
      expect(isEchoStonesPortMessage([])).toBe(false);
    } finally {
      ch.port1.close();
      ch.port2.close();
    }

    const inheritedPos = Object.create({ ts0: 1, s: 2, u: 3, h: 4 });
    expect(
      sanitizeEchoStoneRenderItems([{ pos: inheritedPos, timbre: 'brass', cadence: 'beacon' }]),
    ).toEqual([]);

    const oversized = new Array(MAX_VISIBLE_ECHO_STONES + 10).fill({
      pos: { ts0: 1, s: 2, u: 3, h: 4 },
      timbre: 'brass',
      cadence: 'wonder',
      patina: 2.5,
      activation: -1,
      scale: 99,
      normal: [0, 3, 4],
      seed: 42,
    });
    oversized[1] = null;
    oversized[2] = {
      pos: { ts0: Number.NaN, s: 0, u: 0, h: 0 },
      timbre: 'brass',
      cadence: 'beacon',
    };
    oversized[3] = {
      pos: { ts0: 5, s: 6, u: 7, h: 8 },
      timbre: 'bogus',
      cadence: 'invalid',
      normal: [0, 0, 0],
    };

    const clean = sanitizeEchoStoneRenderItems(oversized);
    expect(clean.length).toBe(MAX_VISIBLE_ECHO_STONES);
    expect(clean[0]?.patina).toBe(1);
    expect(clean[0]?.activation).toBe(0);
    expect(clean[0]?.scale).toBe(2);
    expect(clean[0]?.normal?.[1]).toBeCloseTo(0.6, 5);
    expect(clean[0]?.normal?.[2]).toBeCloseTo(0.8, 5);
    expect(clean[1]?.timbre).toBe('crystal');
    expect(clean[1]?.cadence).toBe('beacon');
    expect(clean[1]?.normal).toBeUndefined();
  });

  it('delivers stones over MessagePort, replays on WebGPU recovery (onPasses), and isolates rings (onRing)', async () => {
    const { scope, dispatchMessage } = makeFakeWorkerScope();
    const hooks = attachEchoStonesRenderBridge(scope);
    const channel = new MessageChannel();
    const sender = createEchoStonesSender(channel.port1);
    const passA = makeFakePass();

    try {
      dispatchMessage({ __arcwardEchoStonesPort: true, port: channel.port2 });
      hooks.onPasses?.([passA], ringA);
      expect(passA.batches.at(-1)).toEqual([]);

      await sendAndWaitPortMessages(channel.port2, 2, () => {
        sender.setReducedMotion(true);
        sender.sendStones(ringAKey, [
          {
            pos: { ts0: 2, s: 12, u: -4, h: 5 },
            timbre: 'reed',
            cadence: 'welcome',
            patina: 0.3,
            activation: 1,
            scale: 1.08,
            seed: 7,
          },
        ]);
      });

      expect(passA.reducedValues.at(-1)).toBe(true);
      expect(passA.batches.at(-1)?.length).toBe(1);
      expect(passA.batches.at(-1)?.[0]?.timbre).toBe('reed');

      // WebGPU device recovery creates a new EchoStonesPass -> replays active stones & reducedMotion.
      const passRecovered = makeFakePass();
      hooks.onPasses?.([passRecovered], ringA);
      expect(passRecovered.reducedValues).toEqual([true]);
      expect(passRecovered.batches.at(-1)?.length).toBe(1);

      // Ring swap clears/isolates stones from ringA; returning restores ringA batch.
      hooks.onRing?.(ringB);
      expect(passRecovered.batches.at(-1)).toEqual([]);
      hooks.onRing?.(ringA);
      expect(passRecovered.batches.at(-1)?.length).toBe(1);

      await sendAndWaitPortMessages(channel.port2, 1, () => {
        sender.clear(ringAKey);
      });
      expect(passRecovered.batches.at(-1)).toEqual([]);
    } finally {
      sender.close();
      channel.port2.close();
    }
  });

  it('bridges ECHO_STONES_EVENT, deduplicates steady state, syncs reducedMotion, and meets Rule-9 budget', async () => {
    const { scope, dispatchMessage } = makeFakeWorkerScope();
    const hooks = attachEchoStonesRenderBridge(scope);
    const pass = makeFakePass();
    const channel = new MessageChannel();
    const doc = new FakeDoc();
    let osReduced = false;
    const mediaListeners = new Set<() => void>();
    const win = {
      localStorage: null,
      matchMedia: () =>
        ({
          get matches() {
            return osReduced;
          },
          addEventListener(_t: string, cb: () => void) {
            mediaListeners.add(cb);
          },
          removeEventListener(_t: string, cb: () => void) {
            mediaListeners.delete(cb);
          },
        }) as unknown as MediaQueryList,
    } as unknown as Window;

    const ringListeners = new Set<(next: { spec: typeof ringB }) => void>();
    const fakeApp = {
      spec: ringA,
      onRingChange(cb: (next: { spec: typeof ringB }) => void) {
        ringListeners.add(cb);
        return () => ringListeners.delete(cb);
      },
    } as unknown as Pick<App, 'spec' | 'onRingChange'>;

    dispatchMessage({ __arcwardEchoStonesPort: true, port: channel.port2 });
    hooks.onPasses?.([pass], ringA);

    const postSpy = vi.spyOn(channel.port1, 'postMessage');
    let relay: ReturnType<typeof attachEchoStonesRenderRelay> | null = null;

    try {
      await sendAndWaitPortMessages(channel.port2, 1, () => {
        relay = attachEchoStonesRenderRelay(fakeApp, {
          renderPort: channel.port1,
          doc,
          win,
          storage: null,
        });
      });
      expect(pass.reducedValues.at(-1)).toBe(false);

      const detail: EchoStonesPanelDetail = {
        active: true,
        stones: [
          {
            id: 'stone-a',
            pos: { ts0: 1, s: 20, u: -5, h: 3 },
            timbre: 'brass',
            cadence: 'beacon',
            phrase: { direction: 'spinward', subject: 'water', distance: '40m', glyph: 'wave' },
            label: 'Spinward water',
            patina: 0.2,
            distanceM: 12,
            direction: 'center',
            author: 'local',
          },
          {
            id: 'stone-b',
            pos: { ts0: 1, s: 55, u: 12, h: 3 },
            timbre: 'basalt',
            cadence: 'mystery',
            phrase: { direction: 'antispinward', subject: 'ruin', distance: 'near', glyph: 'arch' },
            label: 'Antispinward ruin',
            patina: 0.8,
            distanceM: ECHO_AUDIBLE_RANGE_M * 0.5,
            direction: 'right',
            author: 'local',
          },
        ],
        nearest: null,
        totalCount: 2,
        maxCount: 24,
        playbackPolicy: 'manual',
        playback: {
          stoneId: 'stone-a',
          active: true,
          progress: 0.4,
          timbre: 'brass',
          cadence: 'beacon',
          label: 'Spinward water',
          direction: 'center',
          patina: 0.2,
        },
        statusMessage: null,
        readView: () => false,
      };

      const mapped = echoStonesDetailToRenderItems(detail);
      expect(mapped.length).toBe(2);
      expect(mapped[0]?.activation).toBe(1);
      expect(mapped[0]?.scale).toBe(1.08);
      expect(mapped[1]?.activation).toBeCloseTo(0.18 + 0.5 * 0.27, 5);

      const beforePosts = postSpy.mock.calls.length;
      await sendAndWaitPortMessages(channel.port2, 1, () => {
        doc.dispatchEvent(new CustomEvent(ECHO_STONES_EVENT, { detail }));
        doc.dispatchEvent(new CustomEvent(ECHO_STONES_EVENT, { detail }));
        // Identical second detail must be deduplicated cleanly (only 1 postMessage).
        expect(postSpy.mock.calls.length - beforePosts).toBe(1);
      });
      expect(pass.batches.at(-1)?.length).toBe(2);
      expect(pass.batches.at(-1)?.[0]?.activation).toBe(1);

      // Sync OS reduced-motion and A11Y_SETTINGS_CHANGE_EVENT.
      await sendAndWaitPortMessages(channel.port2, 1, () => {
        osReduced = true;
        for (const cb of mediaListeners) cb();
      });
      expect(pass.reducedValues.at(-1)).toBe(true);

      await sendAndWaitPortMessages(channel.port2, 2, () => {
        osReduced = false;
        for (const cb of mediaListeners) cb();
        doc.dispatchEvent(
          new CustomEvent(A11Y_SETTINGS_CHANGE_EVENT, {
            detail: { reducedMotion: true },
          }),
        );
      });
      expect(pass.reducedValues.at(-1)).toBe(true);

      // Ring switch clears stones cleanly.
      await sendAndWaitPortMessages(channel.port2, 1, () => {
        for (const cb of ringListeners) cb({ spec: ringB });
        hooks.onRing?.(ringB);
      });
      expect(pass.batches.at(-1)).toEqual([]);
      expect(ringBKey).not.toBe(ringAKey);

      // Rule-9 normalised CPU budget for converting 24 panel stones (real < 0.2 ms, 10x CI = 2 ms).
      const m = await measureBudget(() => echoStonesDetailToRenderItems(detail), {
        rounds: 5,
        warmups: 1,
        pauseMs: 5,
      });
      expect(m.normalisedMs).toBeLessThan(2);
    } finally {
      postSpy.mockRestore();
      (relay as { stop(): void } | null)?.stop();
      channel.port2.close();
    }
  });

  it('wires configure(boot) exclusively to the render worker and cleans up unclaimed ports', () => {
    expect(echoStonesFlag.name).toBe(ECHO_STONES_FLAG);

    const posted: Array<{ kind: string; data: unknown }> = [];
    const boot = {
      workers(kind: 'render' | 'sim' | 'worldgen', _index?: number) {
        return {
          postMessage(data: unknown) {
            posted.push({ kind, data });
          },
        } as unknown as Worker;
      },
    };

    const disposeAbort = configureDeclarativeBoot(echoStonesFlag, boot as unknown as AppOptions);
    expect(posted.length).toBe(0);
    boot.workers('sim', 0);
    boot.workers('worldgen', 0);
    expect(posted.length).toBe(0);

    boot.workers('render', 0);
    boot.workers('render', 1);
    expect(posted.length).toBe(1);
    expect(posted[0]?.kind).toBe('render');
    expect(isEchoStonesPortMessage(posted[0]?.data)).toBe(true);
    if (isEchoStonesPortMessage(posted[0]?.data)) {
      posted[0].data.port.close();
    }
    disposeAbort?.();
  });

  it('isolates null passes, malformed specs, prototype-inherited items, -0 coords, and throwing hooks', () => {
    const inheritedEntry = Object.create({
      pos: { ts0: 1, s: 2, u: 3, h: 4 },
      timbre: 'brass',
      cadence: 'warning',
    });
    expect(sanitizeEchoStoneRenderItems([inheritedEntry, []])).toEqual([]);

    const negZero = sanitizeEchoStoneRenderItems([
      {
        pos: { ts0: -0, s: -0, u: -0, h: -0 },
        timbre: 'crystal',
        cadence: 'beacon',
        patina: -0,
        activation: -0,
        seed: -0,
      },
    ]);
    expect(negZero).toHaveLength(1);
    expect(Object.is(negZero[0]?.pos.ts0, 0)).toBe(true);
    expect(Object.is(negZero[0]?.pos.s, 0)).toBe(true);
    expect(Object.is(negZero[0]?.patina, 0)).toBe(true);
    expect(Object.is(negZero[0]?.activation, 0)).toBe(true);
    expect(Object.is(negZero[0]?.seed, 0)).toBe(true);

    const { scope } = makeFakeWorkerScope();
    const hooks = attachEchoStonesRenderBridge(scope, {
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
    expect(() => hooks.onInit?.({} as never)).not.toThrow();
    expect(() => hooks.onRing?.(null as never)).not.toThrow();
    expect(() => hooks.onPasses?.([null as never, makeFakePass()], ringA)).not.toThrow();
    expect(() => hooks.onPasses?.(null as never, null as never)).not.toThrow();
  });

  it('pulses individual 3D stone monoliths via pulseStone and ECHO_STONE_PULSE_EVENT without breaking sibling or ring-switch state', async () => {
    const channel = new MessageChannel();
    const { scope, dispatchMessage } = makeFakeWorkerScope();
    const pass = makeFakePass();
    const hooks = attachEchoStonesRenderBridge(scope);
    dispatchMessage({ __arcwardEchoStonesPort: true, port: channel.port1 });
    hooks.onPasses?.([pass], ringA);

    const doc = new FakeDoc() as unknown as Document;
    const win = {
      matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
      localStorage: { getItem: () => null },
    } as unknown as Window;
    const ringListeners = new Set<(next: { spec: typeof ringA }) => void>();
    const relay = attachEchoStonesRenderRelay(
      {
        spec: ringA,
        onRingChange(cb) {
          ringListeners.add(cb as (next: { spec: typeof ringA }) => void);
          return () => ringListeners.delete(cb as (next: { spec: typeof ringA }) => void);
        },
      },
      { renderPort: channel.port2, doc, win, storage: null },
    );

    try {
      const detail: EchoStonesPanelDetail = {
        active: true,
        stones: [
          {
            id: 'stone-1',
            pos: { ts0: 0, s: 10, u: 0, h: 12 },
            timbre: 'crystal',
            cadence: 'beacon',
            phrase: { direction: 'here', subject: 'overlook', distance: 'near', glyph: 'arch' },
            label: 'Here overlook',
            patina: 0.1,
            distanceM: 12,
            direction: 'center',
            author: 'local',
          },
          {
            id: 'stone-2',
            pos: { ts0: 0, s: 22, u: 3, h: 12 },
            timbre: 'brass',
            cadence: 'welcome',
            phrase: { direction: 'port', subject: 'water', distance: 'far', glyph: 'star' },
            label: 'Port water',
            patina: 0.4,
            distanceM: 28,
            direction: 'left',
            author: 'local',
          },
        ],
        nearest: {
          id: 'stone-1',
          pos: { ts0: 0, s: 10, u: 0, h: 12 },
          timbre: 'crystal',
          cadence: 'beacon',
          phrase: { direction: 'here', subject: 'overlook', distance: 'near', glyph: 'arch' },
          label: 'Here overlook',
          patina: 0.1,
          distanceM: 12,
          direction: 'center',
          author: 'local',
        },
        playback: null,
      };

      await sendAndWaitPortMessages(channel.port1, 1, () => {
        doc.dispatchEvent(new CustomEvent(ECHO_STONES_EVENT, { detail }));
      });
      expect(pass.batches.at(-1)?.[1]?.activation).toBeCloseTo(0.18 + (1 - 28 / 64) * 0.27, 4);
      expect(pass.batches.at(-1)?.[1]?.seed).toBe(hashEchoStoneId('stone-2'));

      // Pulse stone-2 via public ECHO_STONE_PULSE_EVENT while keeping stone-1 untouched.
      await sendAndWaitPortMessages(channel.port1, 1, () => {
        dispatchEchoStonePulse(doc, { stoneId: 'stone-2', active: true, intensity: 1 });
      });
      const pulsedBatch = pass.batches.at(-1);
      expect(pulsedBatch?.[0]?.activation).toBe(0.65);
      expect(pulsedBatch?.[1]?.activation).toBe(1);
      expect(pulsedBatch?.[1]?.scale).toBeCloseTo(1.1, 4);

      // Pulse survives GPU recovery (`onPasses` replay) until explicitly released.
      hooks.onPasses?.([pass], ringA);
      expect(pass.batches.at(-1)?.[1]?.activation).toBe(1);

      // Prototype-inherited or invalid pulse payloads are ignored cleanly.
      doc.dispatchEvent(
        new CustomEvent(ECHO_STONE_PULSE_EVENT, {
          detail: Object.create({ stoneId: 'stone-1', active: true }),
        }),
      );
      expect(pass.batches.at(-1)?.[0]?.activation).toBe(0.65);

      // Releasing stone-2 restores baseline activation and scale cleanly.
      await sendAndWaitPortMessages(channel.port1, 1, () => {
        dispatchEchoStonePulse(doc, { stoneId: 'stone-2', active: false });
      });
      const unlitBatch = pass.batches.at(-1);
      expect(unlitBatch?.[1]?.activation).toBeLessThan(0.5);
      expect(unlitBatch?.[1]?.scale).toBe(1);

      // Pulsing then switching rings clears prior pulses cleanly.
      await sendAndWaitPortMessages(channel.port1, 1, () => {
        dispatchEchoStonePulse(doc, { seed: hashEchoStoneId('stone-2'), active: true });
      });
      expect(pass.batches.at(-1)?.[1]?.activation).toBe(1);
      await sendAndWaitPortMessages(channel.port1, 1, () => {
        for (const cb of ringListeners) cb({ spec: ringB });
        hooks.onRing?.(ringB);
      });
      expect(pass.batches.at(-1)).toEqual([]);
    } finally {
      relay.stop();
      channel.port1.close();
    }
  });

  it('relays seeded ancient Builder Echo-Stones alongside user stones onto EchoStonesPass with weathered patina', async () => {
    const channel = new MessageChannel();
    const { scope, dispatchMessage } = makeFakeWorkerScope();
    const pass = makeFakePass();
    const hooks = attachEchoStonesRenderBridge(scope);
    dispatchMessage({ __arcwardEchoStonesPort: true, port: channel.port1 });
    hooks.onPasses?.([pass], ringA);

    const doc = new FakeDoc() as unknown as Document;
    const win = {
      matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
      localStorage: { getItem: () => null },
    } as unknown as Window;
    const relay = attachEchoStonesRenderRelay(
      { spec: ringA, onRingChange: () => () => {} },
      { renderPort: channel.port2, doc, win, storage: null },
    );

    try {
      const detail: EchoStonesPanelDetail = {
        active: true,
        stones: [
          {
            id: 'ancient:site:0000cafe',
            pos: { ts0: 0, s: 24, u: 2, h: 12 },
            timbre: 'basalt',
            cadence: 'mystery',
            phrase: { direction: 'spinward', subject: 'ruin', distance: '40m', glyph: 'arch' },
            label: 'Spinward builder ruin 40 m',
            patina: 0.92,
            distanceM: 18,
            direction: 'center',
            author: 'ancient:builders',
          },
        ],
        nearest: null,
        playback: null,
      };
      await sendAndWaitPortMessages(channel.port1, 1, () => {
        doc.dispatchEvent(new CustomEvent(ECHO_STONES_EVENT, { detail }));
      });
      const relayed = pass.batches.at(-1);
      expect(relayed).toHaveLength(1);
      expect(relayed?.[0]?.timbre).toBe('basalt');
      expect(relayed?.[0]?.cadence).toBe('mystery');
      expect(relayed?.[0]?.patina).toBeCloseTo(0.92, 4);
      expect(relayed?.[0]?.seed).toBe(hashEchoStoneId('ancient:site:0000cafe'));
    } finally {
      relay.stop();
      channel.port1.close();
    }
  });
});
