// Deterministic Node tests for `?flags=gear` SurveyLensPass render bridge (#1808, #1617).
import type { RenderPass, WorkerScope } from '@arcward/core';
import type { RenderWorkerHooks } from '@arcward/render';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import {
  collectRenderWorkerBridgeAttachers,
  composeRenderWorkerBridges,
} from '../workers/render-bridges.ts';
import {
  attachGearRenderBridge,
  createGearRenderSender,
  isGearPortMessage,
  type SurveyLensPassTaker,
  type SurveyLensRenderState,
  sanitizeSurveyLensRenderState,
} from './render-bridge.ts';

function makeMockPortPair() {
  const listeners1 = new Set<(ev: MessageEvent) => void>();
  const listeners2 = new Set<(ev: MessageEvent) => void>();
  let closed1 = false;
  let closed2 = false;

  const port1 = {
    started: false,
    addEventListener(type: string, fn: (ev: MessageEvent) => void) {
      if (type === 'message') listeners1.add(fn);
    },
    removeEventListener(type: string, fn: (ev: MessageEvent) => void) {
      if (type === 'message') listeners1.delete(fn);
    },
    start() {
      port1.started = true;
    },
    postMessage(data: unknown) {
      if (closed1 || closed2) throw new Error('closed');
      for (const fn of listeners2) fn({ data } as MessageEvent);
    },
    close() {
      closed1 = true;
    },
  } as unknown as MessagePort & { started: boolean };

  const port2 = {
    started: false,
    addEventListener(type: string, fn: (ev: MessageEvent) => void) {
      if (type === 'message') listeners2.add(fn);
    },
    removeEventListener(type: string, fn: (ev: MessageEvent) => void) {
      if (type === 'message') listeners2.delete(fn);
    },
    start() {
      port2.started = true;
    },
    postMessage(data: unknown) {
      if (closed1 || closed2) throw new Error('closed');
      for (const fn of listeners1) fn({ data } as MessageEvent);
    },
    close() {
      closed2 = true;
    },
  } as unknown as MessagePort & { started: boolean };

  return {
    port1,
    port2,
    isClosed2: () => closed2,
  };
}

function makeMockScope() {
  const listeners = new Set<(ev: MessageEvent) => void>();
  const scope: Pick<WorkerScope, 'addEventListener'> & { dispatch(data: unknown): void } = {
    addEventListener(type: string, fn: (ev: never) => void) {
      if (type === 'message') {
        listeners.add(fn as unknown as (ev: MessageEvent) => void);
      }
    },
    dispatch(data: unknown) {
      for (const fn of listeners) fn({ data } as MessageEvent);
    },
  };
  return scope;
}

function makeTakerPass(shouldThrow = false): RenderPass &
  SurveyLensPassTaker & {
    calls: Array<SurveyLensRenderState | null>;
    reducedCalls: boolean[];
  } {
  const calls: Array<SurveyLensRenderState | null> = [];
  const reducedCalls: boolean[] = [];
  return {
    name: 'survey-lens',
    order: 785,
    calls,
    reducedCalls,
    init: async () => {},
    setRing: () => {},
    encode: () => {},
    destroy: () => {},
    setReducedMotion(reduced: boolean) {
      reducedCalls.push(reduced);
    },
    setLensState(state: SurveyLensRenderState | null) {
      calls.push(state);
      if (shouldThrow) throw new Error('boom');
    },
  };
}

describe('gear/render-bridge (#1808, #1617)', () => {
  it('is auto-discovered by workers/render-bridges without editing workers/render.ts', () => {
    const attachers = collectRenderWorkerBridgeAttachers();
    expect(attachers).toContain(attachGearRenderBridge);
    const composed = composeRenderWorkerBridges(makeMockScope(), {});
    expect(typeof composed.onPasses).toBe('function');
    expect(typeof composed.onRing).toBe('function');
  });

  it('stays strictly dormant when ?flags=gear port is absent and validates MessagePort handoffs', () => {
    const scope = makeMockScope();
    const baseEvents: string[] = [];
    const baseHooks: RenderWorkerHooks = {
      onInit: () => baseEvents.push('init'),
      onRing: () => baseEvents.push('ring'),
      onPasses: () => baseEvents.push('passes'),
    };
    const hooks = attachGearRenderBridge(scope, baseHooks);
    const taker = makeTakerPass();
    const spec = ringSpecFromName('amber-reach').spec;

    hooks.onInit?.({} as Parameters<NonNullable<RenderWorkerHooks['onInit']>>[0]);
    hooks.onPasses?.([taker], spec);
    hooks.onRing?.(spec);

    expect(baseEvents).toEqual(['init', 'passes', 'ring']);
    // Inactive bridge sends only null (zero draws), never enabling SurveyLensPass.
    expect(taker.calls).toEqual([null]);

    expect(isGearPortMessage(null)).toBe(false);
    expect(isGearPortMessage({ __arcwardGearPort: false })).toBe(false);
    expect(isGearPortMessage({ __arcwardGearPort: true, port: {} })).toBe(false);
    expect(isGearPortMessage({ __arcwardGearPort: true, port: makeMockPortPair().port2 })).toBe(
      true,
    );
  });

  it('sanitizes and clamps incoming SurveyLensRenderState values and ruin markers', () => {
    expect(sanitizeSurveyLensRenderState(null)).toBeNull();
    expect(sanitizeSurveyLensRenderState({ active: false, mode: 'long-range' })).toBeNull();
    expect(sanitizeSurveyLensRenderState({ active: true, intensity: 1e-5 })).toBeNull();
    expect(sanitizeSurveyLensRenderState({ active: true, intensity: -1 })).toBeNull();

    const sanitized = sanitizeSurveyLensRenderState({
      active: true,
      mode: 'invalid-mode',
      intensity: 5,
      rangeM: 2,
      contourStepM: 999,
      contourWeight: Number.NaN,
      hydroWeight: -2,
      ruinWeight: 8,
      vignetteWeight: 2,
      ruinMarkers: [
        { camRelPosM: [Number.NaN, 0, 0], radiusM: 50 },
        { ringPos: { ts0: 1, s: 2, u: 3, h: 4 }, radiusM: 0, strength: 1 },
        { ringPos: { ts0: 1, s: 2, u: 3, h: 4 }, radiusM: 120, strength: 0 },
        { ringPos: { ts0: 0, s: 10, u: -2, h: 5 }, radiusM: 1, strength: 0.7 },
        { camRelPosM: [10, 20, 30], radiusM: 9999, strength: 2 },
        { camRelPosM: [1, 2, 3], radiusM: 40, strength: 0.5 },
        { camRelPosM: [4, 5, 6], radiusM: 40, strength: 0.5 },
        { camRelPosM: [7, 8, 9], radiusM: 40, strength: 0.5 },
      ],
    });

    expect(sanitized).toEqual({
      active: true,
      mode: 'standard',
      intensity: 1,
      rangeM: 10,
      contourStepM: 200,
      hydroWeight: 0,
      ruinWeight: 2,
      vignetteWeight: 1,
      ruinMarkers: [
        { ringPos: { ts0: 0, s: 10, u: -2, h: 5 }, radiusM: 4, strength: 0.7 },
        { camRelPosM: [10, 20, 30], radiusM: 2500, strength: 1 },
        { camRelPosM: [1, 2, 3], radiusM: 40, strength: 0.5 },
        { camRelPosM: [4, 5, 6], radiusM: 40, strength: 0.5 },
      ],
    });
  });

  it('delivers state over MessagePort, replays across onPasses, isolates across onRing, and catches taker errors', () => {
    const scope = makeMockScope();
    const hooks = attachGearRenderBridge(scope);
    const { port1, port2, isClosed2 } = makeMockPortPair();
    const secondPair = makeMockPortPair();

    const specA = ringSpecFromName('amber-reach').spec;
    const specB = ringSpecFromName('verdant-halo').spec;
    const keyA = ringKey(specA);
    const keyB = ringKey(specB);

    const taker1 = makeTakerPass();
    hooks.onPasses?.([taker1], specA);
    scope.dispatch({ __arcwardGearPort: true, port: port2 });
    expect(port2.started).toBe(true);

    const sender = createGearRenderSender(port1);
    sender.send(
      keyA,
      {
        active: true,
        mode: 'script-decoder',
        ruinMarkers: [{ ringPos: { ts0: 0, s: 5, u: 1, h: 2 }, radiusM: 32, strength: 1 }],
      },
      true,
    );

    expect(taker1.reducedCalls.at(-1)).toBe(true);
    expect(taker1.calls.at(-1)).toEqual({
      active: true,
      mode: 'script-decoder',
      ruinMarkers: [{ ringPos: { ts0: 0, s: 5, u: 1, h: 2 }, radiusM: 32, strength: 1 }],
    });

    // Device recovery / pass rebuild replays the active state for the same ring.
    const takerRecovered = makeTakerPass();
    hooks.onPasses?.([takerRecovered], specA);
    expect(takerRecovered.calls).toEqual([
      {
        active: true,
        mode: 'script-decoder',
        ruinMarkers: [{ ringPos: { ts0: 0, s: 5, u: 1, h: 2 }, radiusM: 32, strength: 1 }],
      },
    ]);

    // Switching ring clears mismatched state cleanly, and returning to specA restores it.
    hooks.onRing?.(specB);
    expect(takerRecovered.calls.at(-1)).toBeNull();
    hooks.onRing?.(specA);
    expect(takerRecovered.calls.at(-1)?.mode).toBe('script-decoder');

    // Clear with non-matching ringKey preserves current ring; matching ringKey clears it.
    sender.clear(keyB);
    expect(takerRecovered.calls.at(-1)?.mode).toBe('script-decoder');
    sender.clear(keyA);
    expect(takerRecovered.calls.at(-1)).toBeNull();

    // Taker exceptions are caught and isolated cleanly; rebinding closes the prior port.
    const throwingTaker = makeTakerPass(true);
    hooks.onPasses?.([throwingTaker], specA);
    expect(() => sender.send(keyA, { active: true, mode: 'thermal-scanner' })).not.toThrow();

    scope.dispatch({ __arcwardGearPort: true, port: secondPair.port2 });
    expect(isClosed2()).toBe(true);

    sender.close();
  });

  it('rejects null passes, non-array passes, prototype-inherited messages, malformed specs, and throwing baseHooks', () => {
    const scope = makeMockScope();
    const throwingHooks = {
      onInit() {
        throw new Error('init boom');
      },
      onRing() {
        throw new Error('ring boom');
      },
      onPasses() {
        throw new Error('passes boom');
      },
    };
    const hooks = attachGearRenderBridge(scope, throwingHooks);
    const { port1, port2 } = makeMockPortPair();

    // Prototype-inherited or array port handoff messages are rejected.
    expect(isGearPortMessage(Object.create({ __arcwardGearPort: true, port: port2 }))).toBe(false);
    expect(isGearPortMessage([])).toBe(false);
    expect(sanitizeSurveyLensRenderState(Object.create({ active: true }))).toBeNull();
    expect(sanitizeSurveyLensRenderState([])).toBeNull();

    // Null/malformed passes, non-array passes, null spec, and throwing hooks never crash.
    const specA = ringSpecFromName('amber-reach').spec;
    const taker = makeTakerPass();
    expect(() => hooks.onInit?.({} as never)).not.toThrow();
    expect(() => hooks.onRing?.(null as unknown as typeof specA)).not.toThrow();
    expect(() =>
      hooks.onPasses?.([null as unknown as RenderPass, taker], null as unknown as typeof specA),
    ).not.toThrow();
    expect(() => hooks.onPasses?.('not-an-array' as unknown as RenderPass[], specA)).not.toThrow();

    // Nullish port sender degrades to a safe no-op without throwing.
    const noopSender = createGearRenderSender(null as unknown as MessagePort);
    expect(() => noopSender.send(ringKey(specA), { active: true })).not.toThrow();
    expect(() => noopSender.clear()).not.toThrow();
    expect(() => noopSender.close()).not.toThrow();

    // Prototype-inherited port payloads are ignored cleanly.
    hooks.onPasses?.([taker], specA);
    scope.dispatch({ __arcwardGearPort: true, port: port2 });
    const prevLen = taker.calls.length;
    port1.postMessage(
      Object.create({ type: 'setLens', ringKey: ringKey(specA), state: { active: true } }),
    );
    expect(taker.calls.length).toBe(prevLen);
  });
});
