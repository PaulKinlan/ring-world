import {
  absS,
  fromAbsS,
  type MainToSim,
  PROTOCOL_VERSION,
  type RingPos,
  type SimToMain,
} from '@arcward/core';
import {
  CYLINDER_LIGHT_SOURCES_FLAG,
  frameDayFractionAt,
  frameTimeForDayFraction,
} from '@arcward/light';
import { buildOneillCylinderRingSpec } from '@arcward/render';
import type { UiHandle } from '@arcward/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import { buildRing, timeForT } from '../world.ts';
import {
  buildNavigationUrl,
  isFreshNewWorldNavigation,
} from './ui-onboarding-and-privacy/navigation.ts';
import {
  FOUR_TIER_QUALITY_FLAG,
  fourTierQualityUiBridge,
} from './ui-onboarding-and-privacy/quality.ts';
import { mountNavigation } from './ui-onboarding-and-privacy/spa.ts';
import { createViewBinding } from './ui-onboarding-and-privacy/view.ts';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('ui-onboarding-and-privacy four-tier quality bridge (#4603)', () => {
  it('omits setQualityPreset and initialQualityPreset when four-tier-quality flag is absent', () => {
    const app = {
      flags: ['render-sky', 'ui-onboarding-and-privacy'],
      address: { ring: 'amber-hollow', overrides: {}, flags: [] },
      qualityPreset: 'medium',
      setQualityPreset: () => {},
      setQuality: () => {},
    };
    const res = fourTierQualityUiBridge(app);
    expect(res.isActive).toBe(false);
    expect(res.initialQualityPreset).toBeUndefined();
    expect(res.api.setQualityPreset).toBeUndefined();
  });

  it('wires setQualityPreset cleanly onto app.setQualityPreset or falls back to app.setQuality when active', () => {
    const presetCalls: string[] = [];
    const legacyCalls: string[] = [];

    const withPresetApp = {
      flags: [FOUR_TIER_QUALITY_FLAG],
      qualityPreset: 'medium',
      setQualityPreset: (p: string) => presetCalls.push(p),
      setQuality: (q: string) => legacyCalls.push(q),
    };
    const res1 = fourTierQualityUiBridge(withPresetApp);
    expect(res1.isActive).toBe(true);
    expect(res1.initialQualityPreset).toBe('medium');
    res1.api.setQualityPreset?.('ultra');
    res1.api.setQualityPreset?.('invalid' as never);
    expect(presetCalls).toEqual(['ultra']);
    expect(legacyCalls).toEqual([]);

    const fallbackOnlyApp = {
      address: { ring: 'amber-hollow', overrides: {}, flags: [FOUR_TIER_QUALITY_FLAG] },
      setQuality: (q: string) => legacyCalls.push(q),
    };
    const res2 = fourTierQualityUiBridge(fallbackOnlyApp);
    expect(res2.isActive).toBe(true);
    expect(res2.initialQualityPreset).toBeUndefined();
    res2.api.setQualityPreset?.('medium');
    res2.api.setQualityPreset?.('ultra');
    expect(legacyCalls).toEqual(['low', 'high']);
  });

  it('defaults New world hops to terrainVersion=2 while preserving ?terrainVersion=1|2 across class switches (#5950)', () => {
    const origin = 'https://arcward.app';
    expect(buildNavigationUrl('/r/amber-hollow?class=great', '?terrainVersion=1', origin)).toBe(
      '/r/amber-hollow?class=great&terrainVersion=1',
    );
    expect(buildNavigationUrl('/r/amber-hollow?class=great', '?terrainVersion=2', origin)).toBe(
      '/r/amber-hollow?class=great&terrainVersion=2',
    );
    expect(
      buildNavigationUrl(
        '/r/amber-hollow?class=great&terrainVersion=2',
        '?terrainVersion=1',
        origin,
      ),
    ).toBe('/r/amber-hollow?class=great&terrainVersion=2');
    expect(buildNavigationUrl('/r/amber-hollow?class=great', '?terrainVersion=9', origin)).toBe(
      '/r/amber-hollow?class=great',
    );

    expect(isFreshNewWorldNavigation('/r/velvet-ridge', origin, 'amber-hollow')).toBe(true);
    expect(isFreshNewWorldNavigation('/r/velvet-ridge?flags=hud', origin, 'amber-hollow')).toBe(
      true,
    );
    expect(isFreshNewWorldNavigation('/r/amber-hollow?class=great', origin, 'amber-hollow')).toBe(
      false,
    );
    expect(isFreshNewWorldNavigation('/r/velvet-ridge/basne-gen/1,2', origin, 'amber-hollow')).toBe(
      false,
    );
    expect(isFreshNewWorldNavigation('/w/velvet-ridge', origin, 'amber-hollow')).toBe(false);

    let href = `${origin}/r/amber-hollow?terrainVersion=1`;
    const pushed: string[] = [];
    const updates: AppRingUpdate[] = [];
    const initialSpec = buildRing('amber-hollow', {}).spec;
    const mockLoc = {
      get href() {
        return href;
      },
      origin,
      get pathname() {
        return new URL(href).pathname;
      },
      get search() {
        return new URL(href).search;
      },
      get hash() {
        return new URL(href).hash;
      },
      assign: vi.fn((u: string | URL) => {
        href = new URL(String(u), origin).href;
      }),
      reload: vi.fn(),
    };
    vi.stubGlobal('location', mockLoc);
    const mockWin = {
      location: mockLoc,
      history: {
        state: null,
        pushState: (_s: unknown, _t: string, u?: string | URL | null) => {
          const nextUrl = String(u ?? '/');
          pushed.push(nextUrl);
          href = new URL(nextUrl, origin).href;
        },
      },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    };
    vi.stubGlobal('window', mockWin);

    const appState = {
      address: { ring: 'amber-hollow', overrides: {}, flags: [] } as App['address'],
      flags: [] as string[],
      spec: initialSpec as App['spec'],
      hub: { telemetry: false },
      readCurrentView: () => null,
      updateRing: (next: AppRingUpdate) => {
        updates.push(next);
        appState.spec = next.spec;
        appState.address = next.address;
      },
    };
    const app = appState as unknown as App;

    const cleanups: Array<() => void> = [];
    const navigate = mountNavigation(app, cleanups);

    // Same-ring class switch stays on explicit ?terrainVersion=1.
    navigate('/r/amber-hollow?class=great');
    expect(pushed[0]).toBe('/r/amber-hollow?class=great&terrainVersion=1');
    expect(updates[0]?.spec.terrainVersion).toBeUndefined();

    // "New world" hop upgrades to ?terrainVersion=2 and sets spec.terrainVersion = 2.
    navigate('/r/velvet-ridge');
    expect(pushed[1]).toBe('/r/velvet-ridge?terrainVersion=2');
    expect(updates[1]?.spec.terrainVersion).toBe(2);

    for (const c of cleanups) c();
  });

  it('keeps the sim target separate from stationary velocity and sends four notches per decade', () => {
    const { spec } = buildRing('glasshouse', {});
    const pos = fromAbsS(0, spec.circumferenceM, 0, 2);
    const notches: number[] = [];
    const sent: MainToSim[] = [];
    const updates: Array<Record<string, unknown>> = [];
    const handlers: Array<(m: SimToMain) => void> = [];
    const app = {
      address: { ring: 'glasshouse', overrides: {}, flags: [], t: 0.5 },
      flags: [],
      adjustSpeed: (n: number) => notches.push(n),
      sim: {
        send: (m: MainToSim) => sent.push(m),
        on(kind: string, cb: (m: SimToMain) => void) {
          if (kind === 'view') handlers.push(cb);
        },
      },
    } as unknown as App;
    const binding = createViewBinding(
      app,
      () => spec,
      false,
      () => false,
    );
    binding.attach(
      { update: (patch: Record<string, unknown>) => updates.push(patch) } as unknown as UiHandle,
      [],
    );
    for (const flySpeedLog10 of [1, 1.25, 2.25, 6, 0]) {
      for (const fn of handlers) {
        fn({
          v: PROTOCOL_VERSION,
          type: 'view',
          pos,
          look: [0, 0],
          timeS: 1,
          mode: 'fly',
          flySpeedLog10,
        });
      }
      expect(updates.at(-1)?.flySpeedLog10).toBe(flySpeedLog10);
    }
    binding.api.adjustFlySpeedDecade(1);
    binding.api.adjustFlySpeedDecade(-1);
    binding.api.setFlySpeedLog10(1);
    expect(notches).toEqual([4, -4]);
    expect(sent).toEqual([{ v: PROTOCOL_VERSION, type: 'setFlySpeed', speedLog10: 1 }]);
  });

  it('displays and scrubs active frame light clock on source-lit cylinders in createViewBinding (#6271)', () => {
    const bandedSpec = buildOneillCylinderRingSpec(
      buildRing('glasshouse', {}).spec,
      'banded-cylinder',
    );
    const pos: RingPos = fromAbsS(bandedSpec.circumferenceM / 12, bandedSpec.circumferenceM, 0, 2);
    const sAbs = absS(pos);
    const flags = ['oneill-cylinder', CYLINDER_LIGHT_SOURCES_FLAG];
    const sourceNoonS = frameTimeForDayFraction(bandedSpec, sAbs, 0.5, true);
    const schemeFractionAtNoon = frameDayFractionAt(bandedSpec, sAbs, sourceNoonS, false);
    expect(schemeFractionAtNoon).toBeCloseTo(1 / 12, 6);

    const sent: MainToSim[] = [];
    const uiUpdates: Array<Record<string, unknown>> = [];
    const viewHandlers = new Set<(m: SimToMain) => void>();
    const ringHandlers = new Set<(u: AppRingUpdate) => void>();
    let activeFlags = flags;
    const appState = {
      spec: bandedSpec,
      get flags() {
        return activeFlags;
      },
      address: { ring: 'glasshouse', overrides: {}, flags, t: 0.5 },
      sim: {
        send: (msg: MainToSim) => sent.push(msg),
        on: (kind: string, cb: (m: SimToMain) => void) => {
          if (kind === 'view') {
            viewHandlers.add(cb);
            return () => viewHandlers.delete(cb);
          }
          return () => {};
        },
      },
      onRingChange: (cb: (u: AppRingUpdate) => void) => {
        ringHandlers.add(cb);
        return () => ringHandlers.delete(cb);
      },
      exitPointerLock: () => {},
      adjustSpeed: () => {},
    } as unknown as App;

    const binding = createViewBinding(
      appState,
      () => appState.spec ?? bandedSpec,
      false,
      () => false,
    );
    const cleanups: Array<() => void> = [];
    binding.attach(
      {
        update: (patch: Record<string, unknown>) => uiUpdates.push(patch),
      } as unknown as UiHandle,
      cleanups,
    );

    // 1. Live view & ring-switch ticks use physical source clock (0.5 -> 12:00), not orbital scheme (02:00).
    for (const fn of viewHandlers) {
      fn({ v: PROTOCOL_VERSION, type: 'view', pos, look: [0, 0], timeS: sourceNoonS, mode: 'fly' });
    }
    expect(uiUpdates.at(-1)?.dayFraction).toBeCloseTo(0.5, 10);
    expect((uiUpdates.at(-1)?.address as { t?: number })?.t).toBeCloseTo(0.5, 10);

    for (const fn of ringHandlers) {
      fn({
        spec: bandedSpec,
        address: appState.address,
        spawn: pos,
        look: [0, 0],
        timeS: timeForT(bandedSpec, pos, 0.5, flags),
        mode: 'fly',
        fromClass: bandedSpec.ringClass,
        toClass: bandedSpec.ringClass,
        keepView: false,
      });
    }
    expect(uiUpdates.at(-1)?.dayFraction).toBeCloseTo(0.5, 10);

    // 2. Scrubbing Time HUD to noon (0.5) sends physical source noon timeS.
    binding.api.setTimeOfDay(0.5);
    expect(sent.at(-1)).toEqual({ v: PROTOCOL_VERSION, type: 'setTime', timeS: sourceNoonS });

    // 3. Removing cylinder-light-sources falls back cleanly to scheme clock.
    activeFlags = ['oneill-cylinder'];
    binding.api.setTimeOfDay(0.5);
    expect(sent.at(-1)).toEqual({
      v: PROTOCOL_VERSION,
      type: 'setTime',
      timeS: frameTimeForDayFraction(bandedSpec, sAbs, 0.5, false),
    });

    for (const c of cleanups) c();
  });
});
