import type { RenderPass, WorkerScope } from '@arcward/core';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import type { App, AppOptions, AppRingUpdate } from '../app.ts';
import { clearCraftTelemetry, publishCraftTelemetry } from '../craft/bridge.ts';
import { attachShadowSquares } from '../shadow-squares/boot.ts';
import {
  attachRenderBridge as attachShadowSquaresRenderBridge,
  type ShadowSquaresPassTaker,
  type ShadowSquaresSender,
  sanitizeShadowSquaresConfig,
} from '../shadow-squares/render-bridge.ts';
import { allFlags, flagsOn } from '../skeleton/flags.ts';
import { SKELETON_DEFAULT_FLAGS } from '../skeleton/wire.ts';
import {
  collectRenderWorkerBridgeAttachers,
  composeRenderWorkerBridges,
} from '../workers/render-bridges.ts';
import shadowSquaresFlag, { SHADOW_SQUARES_FLAG } from './shadow-squares.ts';

function makeWorkerScopePair(): {
  scope: Pick<WorkerScope, 'addEventListener'>;
  emitWorkerMsg: (data: unknown) => void;
} {
  const listeners: ((ev: MessageEvent) => void)[] = [];
  return {
    scope: {
      addEventListener(type: string, fn: (ev: MessageEvent) => void) {
        if (type === 'message' && typeof fn === 'function') {
          listeners.push(fn);
        }
      },
    } as unknown as Pick<WorkerScope, 'addEventListener'>,
    emitWorkerMsg(data: unknown) {
      for (const fn of listeners) fn({ data } as MessageEvent);
    },
  };
}

function makeFakeMql(initialMatches = false) {
  const listeners = new Set<(ev: MediaQueryListEvent) => void>();
  return {
    mql: {
      matches: initialMatches,
      media: '(prefers-reduced-motion: reduce)',
      addEventListener(_type: string, fn: (ev: MediaQueryListEvent) => void) {
        listeners.add(fn);
      },
      removeEventListener(_type: string, fn: (ev: MediaQueryListEvent) => void) {
        listeners.delete(fn);
      },
    } as unknown as MediaQueryList,
    fire(matches: boolean) {
      for (const fn of listeners) fn({ matches } as MediaQueryListEvent);
    },
    listenerCount: () => listeners.size,
  };
}

describe('flags/shadow-squares (#2831)', () => {
  it('registers uniquely in allFlags(), keeps bare `/` defaults dormant, and exposes attachRenderBridge', () => {
    const flags = allFlags();
    const matches = flags.filter((f) => f.name === SHADOW_SQUARES_FLAG);
    expect(matches).toHaveLength(1);
    expect(matches[0]).toBe(shadowSquaresFlag);
    expect(shadowSquaresFlag.task).toMatch(/^[a-z0-9-]+$/);
    expect(shadowSquaresFlag.turnsOn.length).toBeGreaterThan(10);
    expect(SKELETON_DEFAULT_FLAGS).not.toContain(SHADOW_SQUARES_FLAG);

    const enabledOnBareRoot = flagsOn(SKELETON_DEFAULT_FLAGS, flags).map((f) => f.name);
    expect(enabledOnBareRoot).not.toContain(SHADOW_SQUARES_FLAG);

    const attachers = collectRenderWorkerBridgeAttachers();
    expect(attachers).toContain(attachShadowSquaresRenderBridge);
  });

  it('transfers MessageChannel ports cleanly in configure() and cleans up on apply()/stop()', async () => {
    const posted: unknown[] = [];
    const opts: Partial<AppOptions> = {
      workers: () =>
        ({
          postMessage(msg: unknown) {
            posted.push(msg);
          },
        }) as unknown as Worker,
    };
    const cleanConfig = shadowSquaresFlag.configure?.(opts as AppOptions);
    expect(typeof cleanConfig).toBe('function');
    opts.workers?.('render', 0);
    expect(posted).toHaveLength(1);

    const { spec } = ringSpecFromName('shadow-port-test', { ringClass: 'small' });
    const cleanApply = shadowSquaresFlag.apply?.({
      spec,
      started: Promise.resolve(true),
    } as unknown as App);
    expect(typeof cleanApply).toBe('function');
    await new Promise((r) => setTimeout(r, 30));
    cleanApply?.();
    cleanConfig?.();
  });

  it('sanitizes gains, enforces ringKey in bridge, syncs reduced-motion & underground telemetry, and stops idempotently', () => {
    expect(
      sanitizeShadowSquaresConfig({
        intensity: Number.NaN,
        wireGlintGain: 9,
        twilightGain: -2,
        enclosure: 3,
        surfaceHeightM: Number.POSITIVE_INFINITY,
      }),
    ).toEqual({
      enabled: true,
      reducedMotion: false,
      intensity: 1,
      wireGlintGain: 2,
      twilightGain: 0,
      underground: false,
      surfaceHeightM: null,
      enclosure: 1,
    });

    const ringA = ringSpecFromName('shadow-a', { ringClass: 'small' }).spec;
    const ringB = ringSpecFromName('shadow-b', { ringClass: 'bishop' }).spec;
    const keyA = ringKey(ringA);
    const keyB = ringKey(ringB);

    const sent: unknown[] = [];
    const sender: ShadowSquaresSender = {
      send: (k, cfg) => sent.push({ k, cfg }),
      setReducedMotion: (r) => sent.push({ reduced: r }),
      clear: (k) => sent.push({ clear: k }),
      close: vi.fn(),
    };
    const mqlState = makeFakeMql(false);
    const ringListeners = new Set<(next: AppRingUpdate) => void>();

    const app = {
      spec: ringA,
      onRingChange: (fn: (next: AppRingUpdate) => void) => {
        ringListeners.add(fn);
        return () => ringListeners.delete(fn);
      },
    } as unknown as App;

    const controller = attachShadowSquares(app, {
      renderSender: sender,
      win: { matchMedia: () => mqlState.mql },
    });

    expect(sent[0]).toMatchObject({
      k: keyA,
      cfg: { enabled: true, reducedMotion: false, intensity: 1, underground: false },
    });

    publishCraftTelemetry(app, {
      tier: 'suit',
      mounted: true,
      speedMps: 0,
      velS: 0,
      velU: 0,
      velH: 0,
      altAglM: -40,
      energy: 1,
      boostActive: false,
      overWater: false,
      grounded: true,
      airDensity: 1,
      effectiveG: 1,
      rollRad: 0,
      reducedMotion: true,
    });
    expect(sent.at(-1)).toMatchObject({
      k: keyA,
      cfg: { underground: true, reducedMotion: true },
    });

    clearCraftTelemetry(app);
    for (const fn of ringListeners) fn({ spec: ringB } as AppRingUpdate);
    expect(sent.at(-1)).toMatchObject({ k: keyB });

    mqlState.fire(true);
    expect(sent.at(-1)).toEqual({ reduced: true });

    controller.stop();
    controller.stop();
    expect(mqlState.listenerCount()).toBe(0);
    expect(ringListeners.size).toBe(0);
    expect(sender.close).toHaveBeenCalledTimes(1);

    const { scope, emitWorkerMsg } = makeWorkerScopePair();
    const pass: RenderPass & ShadowSquaresPassTaker = {
      name: 'shadow-squares',
      order: 264,
      async init() {},
      encode() {},
      destroy() {},
      setEnabled: vi.fn(),
      setReducedMotion: vi.fn(),
      setRing: vi.fn(),
      setIntensity: vi.fn(),
      setWireGlintGain: vi.fn(),
      setTwilightGain: vi.fn(),
      setUnderground: vi.fn(),
      setCaveContext: vi.fn(),
    };
    const composed = composeRenderWorkerBridges(
      scope,
      {},
      {
        '../shadow-squares/render-bridge.ts': {
          attachRenderBridge: attachShadowSquaresRenderBridge,
        },
      },
    );
    const ch = new MessageChannel();
    emitWorkerMsg({ __arcwardShadowSquaresPort: true, port: ch.port2 });
    composed.onPasses?.([pass], ringA);
    expect(pass.setRing).toHaveBeenCalledWith(ringA);
    expect(pass.setEnabled).toHaveBeenCalledWith(true);

    ch.port1.postMessage({
      type: 'setShadowSquares',
      ringKey: keyB,
      config: { enabled: true },
    });
    composed.onRing?.(ringA);
    expect(pass.setEnabled).toHaveBeenLastCalledWith(true);

    ch.port1.close();
    ch.port2.close();
  });
});
