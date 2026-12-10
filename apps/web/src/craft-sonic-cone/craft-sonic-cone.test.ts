import { fromAbsS, TILE_BASE_M, type WorkerScope } from '@arcward/core';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import type { UiCraftState } from '@arcward/ui';
import { describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import { publishCraftTelemetry } from '../craft/bridge.ts';
import {
  attachCraftSonicCone,
  buildSonicConeStateSample,
  SONIC_CONE_SPEED_THRESHOLD_MPS,
  wrapSonicConeAbsS,
} from './boot.ts';
import {
  attachCraftSonicConeRenderBridge,
  createCraftSonicConeSender,
  isCraftSonicConePortMessage,
  MAX_CRAFT_SONIC_CONE_RING_KEY_CHARS,
  sanitizeSonicConeCraft,
} from './render-bridge.ts';

function makeCraft(overrides: Partial<UiCraftState> = {}): UiCraftState {
  return {
    tier: 'ship',
    mounted: true,
    speedMps: 240,
    velS: 240,
    velU: 0,
    velH: 0,
    altAglM: 40,
    energy: 1,
    boostActive: false,
    overWater: false,
    grounded: false,
    airDensity: 1,
    effectiveG: 1,
    rollRad: 0.15,
    reducedMotion: false,
    ...overrides,
  };
}

describe('craft-sonic-cone boot & render-bridge hardening', () => {
  it('wraps extreme ts0/s without overflow, rejects array/invalid inputs, and builds deterministic samples', () => {
    const { spec } = ringSpecFromName('amber-hollow', {});
    const C = spec.circumferenceM;

    expect(wrapSonicConeAbsS(null, C)).toBe(0);
    expect(wrapSonicConeAbsS([] as never, C)).toBe(0);
    expect(wrapSonicConeAbsS({ ts0: 0, s: -0, u: 0, h: 0 }, C)).toBe(0);
    expect(Object.is(wrapSonicConeAbsS({ ts0: 0, s: -0, u: 0, h: 0 }, C), -0)).toBe(false);

    const wrappedExtreme = wrapSonicConeAbsS({ ts0: 1e305, s: 1e308, u: 0, h: 40 }, C);
    expect(Number.isFinite(wrappedExtreme)).toBe(true);
    expect(wrappedExtreme).toBeGreaterThanOrEqual(0);
    expect(wrappedExtreme).toBeLessThan(C);

    const wrappedExact = wrapSonicConeAbsS({ ts0: 1, s: 25, u: 0, h: 40 }, C);
    expect(wrappedExact).toBeCloseTo((TILE_BASE_M + 25) % C, 6);

    const seamPos = fromAbsS(C - 10, C, 0, 50);
    const craft = makeCraft();

    // Array/nullish inputs return dormant sample cleanly.
    expect(buildSonicConeStateSample([] as never, seamPos, craft).active).toBe(false);
    expect(buildSonicConeStateSample(spec, [] as never, craft).active).toBe(false);
    expect(buildSonicConeStateSample(spec, seamPos, [] as never).active).toBe(false);
    expect(buildSonicConeStateSample(spec, seamPos, makeCraft({ mounted: false })).active).toBe(
      false,
    );
    expect(
      buildSonicConeStateSample(
        spec,
        seamPos,
        makeCraft({ speedMps: SONIC_CONE_SPEED_THRESHOLD_MPS - 1, boostActive: false }),
      ).active,
    ).toBe(false);

    // Deterministic seam-crossing sample + finite extreme ts0 sample + non-finite rollRad guard.
    const a = buildSonicConeStateSample(spec, seamPos, craft);
    const b = buildSonicConeStateSample(spec, seamPos, craft);
    expect(a).toEqual(b);
    expect(a.active).toBe(true);
    expect(a.craft.tier).toBe('ship');
    expect(a.craft.craftScaleM).toBe(2.2);

    const extremeSample = buildSonicConeStateSample(
      spec,
      { ts0: 1e305, s: 12, u: 0, h: 60 },
      makeCraft({ rollRad: Number.NaN, boostActive: true }),
    );
    expect(extremeSample.active).toBe(true);
    expect(Number.isFinite(extremeSample.craft.pos.ts0)).toBe(true);
    expect(Number.isFinite(extremeSample.craft.pos.s)).toBe(true);
    expect(extremeSample.craft.rollRad).toBe(0);
    expect(extremeSample.craft.boostIntensity).toBeGreaterThan(0.65);
  });

  it('enforces Object.hasOwn, ringKey length cap, nullish baseHooks, and async MessagePort delivery', async () => {
    // Prototype-inherited tier/pos/port must be rejected.
    const protoCraft = Object.create({
      tier: 'ship',
      pos: { ts0: 0, s: 10, u: 0, h: 20 },
      velS: 300,
      boostIntensity: 1,
    });
    expect(sanitizeSonicConeCraft(protoCraft).tier).toBe('none');
    expect(sanitizeSonicConeCraft([]).tier).toBe('none');
    expect(sanitizeSonicConeCraft(null).tier).toBe('none');

    const clean = sanitizeSonicConeCraft({
      tier: 'flycycle',
      pos: { ts0: -0, s: -0, u: -0, h: -0 },
      velS: -0,
      velU: Number.NaN,
      velH: 99_999,
      speedMps: 500,
      rollRad: -0,
      boostIntensity: 5,
      craftScaleM: 0.1,
    });
    expect(clean.tier).toBe('flycycle');
    expect(Object.is(clean.pos.ts0, -0)).toBe(false);
    expect(Object.is(clean.velS, -0)).toBe(false);
    expect(clean.velU).toBe(0);
    expect(clean.velH).toBe(12_000);
    expect(clean.boostIntensity).toBe(1.5);
    expect(clean.craftScaleM).toBe(0.4);

    const protoMsg = Object.create({
      __arcwardCraftSonicConePort: true,
      port: { addEventListener: () => {} },
    });
    expect(isCraftSonicConePortMessage(protoMsg)).toBe(false);
    expect(isCraftSonicConePortMessage([])).toBe(false);

    const ch = new MessageChannel();
    try {
      const listeners = new Map<string, Set<(ev: MessageEvent) => void>>();
      const scope = {
        addEventListener(type: string, fn: (ev: MessageEvent) => void) {
          let s = listeners.get(type);
          if (!s) {
            s = new Set();
            listeners.set(type, s);
          }
          s.add(fn);
        },
      };
      const setCraftState = vi.fn();
      const setActive = vi.fn();
      const setReducedMotion = vi.fn();
      const { spec } = ringSpecFromName('amber-hollow', {});
      const { spec: otherSpec } = ringSpecFromName('lapis-reef', {});
      const keyA = ringKey(spec);

      // Guard array/nullish baseHooks and null pass entries.
      const hooks = attachCraftSonicConeRenderBridge(
        scope as unknown as Pick<WorkerScope, 'addEventListener'>,
        [] as never,
      );
      hooks.onPasses?.([null as never], spec);
      hooks.onPasses?.(
        [
          {
            name: 'craft-sonic-cone',
            order: 344,
            init: async () => {},
            setRing: () => {},
            encode: () => {},
            destroy: () => {},
            setCraftState,
            setActive,
            setReducedMotion,
          } as never,
        ],
        spec,
      );

      for (const fn of listeners.get('message') ?? []) {
        fn({ data: protoMsg } as MessageEvent);
        fn({ data: { __arcwardCraftSonicConePort: true, port: ch.port2 } } as MessageEvent);
      }

      const sender = createCraftSonicConeSender(ch.port1);
      // Oversized ringKey (> MAX_CRAFT_SONIC_CONE_RING_KEY_CHARS) must be ignored.
      const hugeKey = 'x'.repeat(MAX_CRAFT_SONIC_CONE_RING_KEY_CHARS + 1);
      setCraftState.mockClear();
      sender.send(hugeKey, clean, { active: true });
      await new Promise((r) => setTimeout(r, 20));
      expect(setCraftState).not.toHaveBeenCalled();

      sender.send(keyA, clean, { active: true, reducedMotion: true });
      await vi.waitFor(
        () => {
          expect(setActive).toHaveBeenLastCalledWith(true);
          expect(setReducedMotion).toHaveBeenLastCalledWith(true);
          expect(setCraftState).toHaveBeenLastCalledWith(
            expect.objectContaining({ tier: 'flycycle', speedMps: 500 }),
          );
        },
        { interval: 5 },
      );

      // Switching ring hides stale keyA state; switching back replays it; clear resets.
      hooks.onRing?.(otherSpec);
      expect(setActive).toHaveBeenLastCalledWith(false);
      hooks.onRing?.(spec);
      expect(setActive).toHaveBeenLastCalledWith(true);

      sender.clear(keyA);
      await vi.waitFor(
        () => {
          expect(setActive).toHaveBeenLastCalledWith(false);
        },
        { interval: 5 },
      );
      sender.close();
    } finally {
      ch.port1.close();
      ch.port2.close();
    }
  });

  it('guards nullish/array opts and isolates throwing callbacks/teardown in attachCraftSonicCone', () => {
    const { spec } = ringSpecFromName('amber-hollow', {});
    let ringCb: ((next: AppRingUpdate) => void) | null = null;
    const fakeApp = {
      spec,
      readCurrentView: () => {
        throw new Error('view unavailable');
      },
      onRingChange: (cb: (next: AppRingUpdate) => void) => {
        ringCb = cb;
        return () => {
          throw new Error('unsub failed');
        };
      },
    } as unknown as App;

    // Array opts must not throw.
    const ctrlArray = attachCraftSonicCone(fakeApp, [] as never);
    expect(() => ctrlArray.stop()).not.toThrow();

    const sends: Array<{ active?: boolean; reducedMotion?: boolean; tier: string }> = [];
    let cleared = 0;
    let closed = 0;
    const ctrl = attachCraftSonicCone(fakeApp, {
      win: {
        matchMedia: () => {
          throw new Error('matchMedia broken');
        },
      } as unknown as Window,
      renderSender: {
        send: (_key, craft, opts) => {
          sends.push({
            tier: craft.tier,
            active: opts?.active,
            reducedMotion: opts?.reducedMotion,
          });
        },
        setReducedMotion: () => {},
        clear: () => {
          cleared += 1;
          throw new Error('clear failed');
        },
        close: () => {
          closed += 1;
        },
      },
    });

    publishCraftTelemetry(fakeApp, makeCraft({ speedMps: 320, boostActive: true }));
    expect(sends.at(-1)?.active).toBe(true);
    expect(sends.at(-1)?.tier).toBe('ship');

    ctrl.setEnabled(false);
    expect(ctrl.enabled).toBe(false);
    expect(sends.at(-1)?.active).toBe(false);

    ctrl.setReducedMotion(true);
    expect(ctrl.reducedMotion).toBe(true);

    // Ring change triggers fresh push; stop() isolates throwing cleanup and still calls close().
    const invokeRing = ringCb as ((next: AppRingUpdate) => void) | null;
    invokeRing?.({
      spec,
      address: { ring: 'amber-hollow', overrides: {}, flags: [] },
    } as unknown as AppRingUpdate);
    expect(() => ctrl.stop()).not.toThrow();
    expect(cleared).toBe(1);
    expect(closed).toBe(1);

    // Post-stop calls are no-ops.
    const countAfterStop = sends.length;
    ctrl.setEnabled(true);
    ctrl.refreshNow();
    ctrl.stop();
    expect(sends.length).toBe(countAfterStop);
  });
});
