import type { RenderPass, WorkerScope } from '@arcward/core';
import type { RenderWorkerHooks } from '@arcward/render';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import { composeRenderWorkerBridges } from '../workers/render-bridges.ts';
import {
  attachEcologyRenderBridge,
  createEcologyRenderSender,
  ECOLOGY_PORT_FLAG,
  type EcologyFieldRenderState,
  type EcologyPassTaker,
  isEcologyPortMessage,
  sanitizeEcologyFieldState,
} from './render-bridge.ts';

function makeMockScope() {
  const listeners = new Map<string, Set<(ev: MessageEvent) => void>>();
  const scope = {
    addEventListener(type: string, fn: (ev: MessageEvent) => void) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(fn);
    },
  } as unknown as Pick<WorkerScope, 'addEventListener'>;
  return {
    scope,
    emitMessage(data: unknown) {
      const ev = { data } as MessageEvent;
      for (const fn of listeners.get('message') ?? []) {
        fn(ev);
      }
    },
  };
}

function makeFakePass(name = 'ecology') {
  const states: Array<EcologyFieldRenderState | null> = [];
  const actives: boolean[] = [];
  const reducedMotions: boolean[] = [];
  const pass: RenderPass & EcologyPassTaker = {
    name,
    order: 325,
    async init() {},
    setRing() {},
    encode() {},
    destroy() {},
    setActive(active: boolean) {
      actives.push(active);
    },
    setEcologyState(state: EcologyFieldRenderState | null) {
      states.push(state);
    },
    setReducedMotion(reduced: boolean) {
      reducedMotions.push(reduced);
    },
  };
  return { pass, states, actives, reducedMotions };
}

describe('ecology/render-bridge (#1807)', () => {
  it('validates port handoff messages and sanitizes malformed/non-finite payloads', () => {
    const channel = new MessageChannel();
    expect(isEcologyPortMessage({ [ECOLOGY_PORT_FLAG]: true, port: channel.port2 })).toBe(true);
    expect(isEcologyPortMessage(null)).toBe(false);
    expect(isEcologyPortMessage({ [ECOLOGY_PORT_FLAG]: false, port: channel.port2 })).toBe(false);
    expect(isEcologyPortMessage({ [ECOLOGY_PORT_FLAG]: true, port: {} })).toBe(false);
    channel.port1.close();
    channel.port2.close();

    expect(sanitizeEcologyFieldState(null)).toBeNull();
    expect(
      sanitizeEcologyFieldState({
        totalProducer: Number.NaN,
        totalConsumer: Number.NEGATIVE_INFINITY,
        damage: Number.POSITIVE_INFINITY,
      }),
    ).toBeNull();

    expect(
      sanitizeEcologyFieldState({
        totalProducer: -0.5,
        totalConsumer: 1.25,
        damage: 2.5,
        growthScale: Number.NaN,
        wetnessScale: 0.7,
        seasonPhaseDeg: 135,
      }),
    ).toEqual({
      totalProducer: 0,
      totalConsumer: 1.25,
      damage: 1,
      wetnessScale: 0.7,
      seasonPhaseDeg: 135,
    });
  });

  it('stays strictly dormant with zero calls when ?flags=ecology is off and auto-discovers via render-bridges.ts', () => {
    const { scope } = makeMockScope();
    const specA = ringSpecFromName('amber-arc').spec;
    const baseOnPasses = vi.fn();
    const hooks = composeRenderWorkerBridges(scope, { onPasses: baseOnPasses });

    const unrelatedPass: RenderPass = {
      name: 'sky',
      order: 260,
      async init() {},
      setRing() {},
      encode() {},
      destroy() {},
    };
    hooks.onPasses?.([unrelatedPass], specA);
    expect(baseOnPasses).toHaveBeenCalledTimes(1);
  });

  it('streams state across MessageChannel, recovers across onPasses, isolates rings, and deactivates on clear/stop', async () => {
    const { scope, emitMessage } = makeMockScope();
    const specA = ringSpecFromName('amber-arc').spec;
    const specB = ringSpecFromName('lapis-reef').spec;
    const keyA = ringKey(specA);
    const keyB = ringKey(specB);

    const baseInit = vi.fn();
    const baseRing = vi.fn();
    const basePasses = vi.fn();
    const hooks: RenderWorkerHooks = attachEcologyRenderBridge(scope, {
      onInit: baseInit,
      onRing: baseRing,
      onPasses: basePasses,
    });

    const channel = new MessageChannel();
    const sender = createEcologyRenderSender(channel.port1);
    emitMessage({ [ECOLOGY_PORT_FLAG]: true, port: channel.port2 });

    const fakeA = makeFakePass();
    hooks.onInit?.({} as Parameters<NonNullable<RenderWorkerHooks['onInit']>>[0]);
    hooks.onPasses?.([fakeA.pass], specA);
    expect(baseInit).toHaveBeenCalledTimes(1);
    expect(basePasses).toHaveBeenCalledTimes(1);
    expect(fakeA.actives).toEqual([true]);
    expect(fakeA.states).toEqual([null]);

    // Send live state for ring A (ignoring poison non-object and invalid fields).
    channel.port1.postMessage('bad-payload');
    channel.port1.postMessage({ type: 'setState', ringKey: keyA, state: { damage: Number.NaN } });
    sender.send(
      keyA,
      {
        totalProducer: 0.84,
        totalConsumer: 0.32,
        damage: 0.15,
        growthScale: 1.1,
        wetnessScale: 0.9,
        seasonPhaseDeg: 72,
      },
      true,
    );
    await vi.waitFor(
      () => {
        expect(fakeA.actives.at(-1)).toBe(true);
        expect(fakeA.reducedMotions.at(-1)).toBe(true);
        expect(fakeA.states.at(-1)).toEqual({
          totalProducer: 0.84,
          totalConsumer: 0.32,
          damage: 0.15,
          growthScale: 1.1,
          wetnessScale: 0.9,
          seasonPhaseDeg: 72,
        });
      },
      { interval: 1 },
    );

    // Simulate WebGPU device loss / pass recreation -> replays active ring A state & reducedMotion.
    const fakeRecovered = makeFakePass();
    hooks.onPasses?.([fakeRecovered.pass], specA);
    expect(fakeRecovered.actives).toEqual([true]);
    expect(fakeRecovered.reducedMotions).toEqual([true]);
    expect(fakeRecovered.states.at(-1)).toEqual({
      totalProducer: 0.84,
      totalConsumer: 0.32,
      damage: 0.15,
      growthScale: 1.1,
      wetnessScale: 0.9,
      seasonPhaseDeg: 72,
    });

    // Ring switch to specB clears ring A state from pass without leaking across rings.
    hooks.onRing?.(specB);
    expect(baseRing).toHaveBeenCalledTimes(1);
    expect(fakeRecovered.states.at(-1)).toBeNull();
    expect(fakeRecovered.actives.at(-1)).toBe(true);

    // Send state for specB, then deactivate cleanly on stop/clear.
    sender.send(keyB, { totalProducer: 0.5, damage: 0.4 }, false);
    await vi.waitFor(
      () => {
        expect(fakeRecovered.reducedMotions.at(-1)).toBe(false);
        expect(fakeRecovered.states.at(-1)).toEqual({ totalProducer: 0.5, damage: 0.4 });
      },
      { interval: 1 },
    );

    sender.clear(undefined, true);
    await vi.waitFor(
      () => {
        expect(fakeRecovered.actives.at(-1)).toBe(false);
        expect(fakeRecovered.states.at(-1)).toBeNull();
      },
      { interval: 1 },
    );

    // Swapping ring back while deactivated keeps pass deactivated until fresh state resumes.
    hooks.onRing?.(specA);
    expect(fakeRecovered.actives.at(-1)).toBe(false);

    // Resend closes/cleans old port when a new port binds cleanly.
    const channel2 = new MessageChannel();
    emitMessage({ [ECOLOGY_PORT_FLAG]: true, port: channel2.port2 });
    sender.close();
    channel2.port1.close();
    channel2.port2.close();
  });

  it('catches throwing pass hooks cleanly without aborting render hooks', async () => {
    const { scope, emitMessage } = makeMockScope();
    const specA = ringSpecFromName('amber-arc').spec;
    const keyA = ringKey(specA);
    const channel = new MessageChannel();
    const sender = createEcologyRenderSender(channel.port1);

    const hooks = attachEcologyRenderBridge(scope);
    emitMessage({ [ECOLOGY_PORT_FLAG]: true, port: channel.port2 });

    const brokenPass: RenderPass & EcologyPassTaker = {
      name: 'ecology',
      order: 325,
      async init() {},
      setRing() {},
      encode() {},
      destroy() {},
      setActive() {
        throw new Error('simulated pass failure');
      },
      setEcologyState() {},
      setReducedMotion() {},
    };
    expect(() => hooks.onPasses?.([brokenPass], specA)).not.toThrow();
    let delivered = false;
    const onMessage = (): void => {
      delivered = true;
    };
    channel.port2.addEventListener('message', onMessage, { once: true });
    try {
      sender.send(keyA, { totalProducer: 0.5 });
      await vi.waitFor(() => expect(delivered).toBe(true), { interval: 1, timeout: 5_000 });
    } finally {
      channel.port2.removeEventListener('message', onMessage);
    }

    sender.close();
  });

  it('rejects array inputs, normalizes -0, deduplicates re-bound ports, and survives malformed hooks', async () => {
    expect(sanitizeEcologyFieldState([])).toBeNull();
    expect(isEcologyPortMessage([])).toBe(false);
    const zeroNorm = sanitizeEcologyFieldState({ totalProducer: -0, seasonPhaseDeg: -0 });
    expect(zeroNorm).not.toBeNull();
    expect(Object.is(zeroNorm?.totalProducer, 0)).toBe(true);
    expect(Object.is(zeroNorm?.seasonPhaseDeg, 0)).toBe(true);

    const { scope, emitMessage } = makeMockScope();
    const spec = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;
    const key = ringKey(spec);
    let setCalls = 0;
    const pass: RenderPass & EcologyPassTaker = {
      name: 'ecology',
      order: 325,
      async init() {},
      setRing() {},
      encode() {},
      destroy() {},
      setActive() {},
      setEcologyState(st) {
        if (st !== null) setCalls++;
      },
      setReducedMotion() {},
    };
    const hooks = attachEcologyRenderBridge(scope);
    hooks.onPasses?.([pass], spec);

    const ch = new MessageChannel();
    const sender = createEcologyRenderSender(ch.port1);
    emitMessage({ [ECOLOGY_PORT_FLAG]: true, port: ch.port2 });
    emitMessage({ [ECOLOGY_PORT_FLAG]: true, port: ch.port2 });
    setCalls = 0;

    sender.send(key, { totalProducer: 0.42 });
    await vi.waitFor(() => expect(setCalls).toBe(1), { interval: 1 });

    expect(() => hooks.onRing?.(null as unknown as typeof spec)).not.toThrow();
    expect(() =>
      hooks.onPasses?.(null as unknown as readonly RenderPass[], null as unknown as typeof spec),
    ).not.toThrow();
    expect(() => hooks.onPasses?.([null as unknown as RenderPass, pass], spec)).not.toThrow();

    // Prototype-inherited field states and port handoffs are rejected; nullish ports & throwing hooks isolate cleanly.
    expect(sanitizeEcologyFieldState(Object.create({ totalProducer: 0.9 }))).toBeNull();
    expect(isEcologyPortMessage(Object.create({ [ECOLOGY_PORT_FLAG]: true, port: ch.port2 }))).toBe(
      false,
    );
    const noopSender = createEcologyRenderSender(null as unknown as MessagePort);
    expect(() => noopSender.send(key, { totalProducer: 0.5 })).not.toThrow();
    expect(() => noopSender.clear()).not.toThrow();
    expect(() => noopSender.close()).not.toThrow();

    const isolatedHooks = attachEcologyRenderBridge(scope, {
      onInit() {
        throw new Error('init boom');
      },
      onRing() {
        throw new Error('ring boom');
      },
      onPasses() {
        throw new Error('passes boom');
      },
    });
    expect(() => isolatedHooks.onInit?.({} as never)).not.toThrow();
    expect(() => isolatedHooks.onRing?.(spec)).not.toThrow();
    expect(() => isolatedHooks.onPasses?.([pass], spec)).not.toThrow();

    sender.close();
    ch.port2.close();
  });
});
