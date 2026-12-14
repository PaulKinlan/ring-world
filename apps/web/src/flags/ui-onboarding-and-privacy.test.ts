import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import { buildRing } from '../world.ts';
import {
  buildNavigationUrl,
  isFreshNewWorldNavigation,
} from './ui-onboarding-and-privacy/navigation.ts';
import {
  FOUR_TIER_QUALITY_FLAG,
  fourTierQualityUiBridge,
} from './ui-onboarding-and-privacy/quality.ts';
import { mountNavigation } from './ui-onboarding-and-privacy/spa.ts';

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
});
