import {
  BOOT_FLAG_DESCRIPTORS,
  EAGER_DEFAULT_CONFIGURE_FLAGS,
} from 'virtual:arcward-flag-manifest';
import { describe, expect, it, vi } from 'vitest';
import type { App, AppOptions, WorkerKind } from '../app.ts';
import {
  claimBootPort,
  configureDeclarativeBoot,
  hasBootConfigure,
  linkBootPortsToApp,
} from './flag-helpers.ts';
import { bootFlagPlaceholders } from './flag-manifest.ts';

const DECLARATIVE_BOILERPLATE_FLAGS = [
  'building',
  'caves-lighting',
  'digging',
  'echo-stones',
  'ecology',
  'fauna',
  'lore-decoder',
  'models',
  'season-look',
  'transit',
  'underground-caves',
  'weather',
  'weather-coupled',
  'world-markings',
  'world-screen-atlas',
] as const;

describe('declarative boot ports & /w/ route gating (#6296)', () => {
  it('excludes boilerplate port flags and shared-worlds from EAGER_DEFAULT_CONFIGURE_FLAGS', () => {
    const eager = new Set(EAGER_DEFAULT_CONFIGURE_FLAGS.map((f) => f.name));
    for (const name of DECLARATIVE_BOILERPLATE_FLAGS) {
      expect(eager.has(name), `${name} should be lazy, not eager`).toBe(false);
    }
    expect(eager.has('shared-worlds')).toBe(false);
  });

  it('captures bootPorts, bootWorkerFlags, and sharedRouteOnly in BOOT_FLAG_DESCRIPTORS & placeholders', () => {
    const byName = new Map(BOOT_FLAG_DESCRIPTORS.map((d) => [d.name, d]));
    const placeholders = new Map(bootFlagPlaceholders().map((f) => [f.name, f]));

    const diggingDesc = byName.get('digging');
    expect(diggingDesc?.configure).toBeUndefined();
    expect(diggingDesc?.bootPorts).toHaveLength(2);

    const weatherCoupledDesc = byName.get('weather-coupled');
    expect(weatherCoupledDesc?.configure).toBeUndefined();
    expect(weatherCoupledDesc?.bootPorts).toHaveLength(1);
    expect(weatherCoupledDesc?.bootWorkerFlags).toEqual(['weather-precip', 'weather-coupled']);

    const sharedDesc = byName.get('shared-worlds');
    expect(sharedDesc?.sharedRouteOnly).toBe(true);
    expect(sharedDesc?.bootWorkerFlags).toEqual([
      'shared-world-sync',
      'shared-edits',
      'explorer-avatars',
      'shared-directory',
    ]);

    const diggingStub = placeholders.get('digging');
    expect(hasBootConfigure(diggingStub)).toBe(true);
    expect(diggingStub?.bootPorts).toHaveLength(2);
    expect(hasBootConfigure(placeholders.get('craft'))).toBe(false);
  });

  it('gates shared-worlds default configure preload to /w/ routes', async () => {
    vi.resetModules();
    const { needsOptInConfigurePreload } = await import('./flag-manifest.ts');
    expect(needsOptInConfigurePreload('', '/')).toBe(false);
    expect(needsOptInConfigurePreload('?class=small&t=0.4', '/')).toBe(false);
    expect(needsOptInConfigurePreload('', '/r/amber-hollow')).toBe(false);
    expect(needsOptInConfigurePreload('', '/w/amber-hollow')).toBe(true);
    expect(needsOptInConfigurePreload('?t=0.4', '/w/amber-hollow')).toBe(true);
    expect(needsOptInConfigurePreload('?flags=no-shared-worlds', '/w/amber-hollow')).toBe(false);
  });

  it('isolates transferred MessagePorts per App via linkBootPortsToApp + claimBootPort and cleans up on abort', () => {
    const postedA: Array<{ kind: WorkerKind; msg: unknown }> = [];
    const postedB: Array<{ kind: WorkerKind; msg: unknown }> = [];

    const makeBoot = (posted: Array<{ kind: WorkerKind; msg: unknown }>): AppOptions =>
      ({
        location: { pathname: '/', search: '?flags=weather-coupled', hash: '' },
        workerFlags: [],
        workers: (kind: WorkerKind) =>
          ({
            postMessage(msg: unknown) {
              posted.push({ kind, msg });
            },
          }) as unknown as Worker,
      }) as unknown as AppOptions;

    const flag = bootFlagPlaceholders().find((f) => f.name === 'weather-coupled');
    expect(flag).toBeDefined();
    if (!flag) return;

    const bootA = makeBoot(postedA);
    const bootB = makeBoot(postedB);
    const undoA = configureDeclarativeBoot(flag, bootA);
    const undoB = configureDeclarativeBoot(flag, bootB);

    expect(bootA.workerFlags).toEqual(['weather-precip', 'weather-coupled']);
    bootA.workers?.('sim', 0);
    bootA.workers?.('render', 0);
    bootA.workers?.('render', 1);
    expect(postedA).toHaveLength(1);
    expect(postedA[0]?.kind).toBe('render');

    bootB.workers?.('render', 0);
    expect(postedB).toHaveLength(1);

    const appA = {} as App;
    const appB = {} as App;
    linkBootPortsToApp(bootA, appA);
    linkBootPortsToApp(bootB, appB);

    const token = flag.bootPorts?.[0]?.token ?? '';
    const claimedB = claimBootPort(appB, token);
    const claimedA = claimBootPort(appA, token);
    expect(claimedB).not.toBeNull();
    expect(claimedA).not.toBeNull();
    expect(claimedA).not.toBe(claimedB);
    expect(claimBootPort(appA, token)).toBeNull();

    claimedA?.close();
    claimedB?.close();
    undoA?.();
    undoB?.();
  });

  it('keeps ui-onboarding-and-privacy free of eager quality and speed re-exports', async () => {
    const mod = await import('../flags/ui-onboarding-and-privacy.ts');
    expect(Object.keys(mod).sort()).toEqual(['FRESH_NAV_KEY', 'buildNavigationUrl', 'default']);
  });
});

describe('declarative atmo-hifi, four-tier-quality & mobile-shell cold-boot gating (#6328)', () => {
  it('excludes atmo-hifi, four-tier-quality, and mobile-shell from EAGER_DEFAULT_CONFIGURE_FLAGS', () => {
    const eager = new Set(EAGER_DEFAULT_CONFIGURE_FLAGS.map((f) => f.name));
    expect(eager.has('atmo-hifi')).toBe(false);
    expect(eager.has('four-tier-quality')).toBe(false);
    expect(eager.has('mobile-shell')).toBe(false);

    const byName = new Map(BOOT_FLAG_DESCRIPTORS.map((d) => [d.name, d]));
    expect(byName.get('atmo-hifi')?.bootStripWorkerFlags).toEqual([
      'render-sky',
      'render-atmosphere',
    ]);
    expect(byName.get('four-tier-quality')?.bootEnableSmartQualityDefault).toBe(true);
    expect(byName.get('mobile-shell')?.coarsePointerOnly).toBe(true);
  });

  it('strips atmo-hifi fallback worker flags and toggles enableSmartQualityDefault declaratively', () => {
    const placeholders = new Map(bootFlagPlaceholders().map((f) => [f.name, f]));
    const atmo = placeholders.get('atmo-hifi');
    const fourTier = placeholders.get('four-tier-quality');
    expect(hasBootConfigure(atmo)).toBe(true);
    expect(hasBootConfigure(fourTier)).toBe(true);
    if (!atmo || !fourTier) return;

    const boot = {
      workerFlags: ['atmo-hifi', 'render-sky', 'render-atmosphere', 'craft'],
    } as unknown as AppOptions;
    configureDeclarativeBoot(atmo, boot);
    expect(boot.workerFlags).toEqual(['atmo-hifi', 'craft']);

    const undoSmart = configureDeclarativeBoot(fourTier, boot);
    expect(boot.enableSmartQualityDefault).toBe(true);
    undoSmart?.();
    expect(Object.hasOwn(boot, 'enableSmartQualityDefault')).toBe(false);
  });

  it('gates mobile-shell configure preload to coarse-pointer, narrow touch screens, or ?flags=mobile-shell', async () => {
    const { isLikelyMobileColdBoot } = await import('../mobile/coarse-pointer.ts');
    expect(
      isLikelyMobileColdBoot({
        matchMedia: () => ({ matches: false }) as MediaQueryList,
        navigator: { maxTouchPoints: 0 } as Navigator,
        innerWidth: 1440,
        innerHeight: 900,
      }),
    ).toBe(false);
    expect(
      isLikelyMobileColdBoot({
        matchMedia: (q) => ({ matches: q === '(pointer: coarse)' }) as MediaQueryList,
        navigator: { maxTouchPoints: 0 } as Navigator,
        innerWidth: 1440,
        innerHeight: 900,
      }),
    ).toBe(true);
    expect(
      isLikelyMobileColdBoot({
        matchMedia: () => ({ matches: false }) as MediaQueryList,
        navigator: { maxTouchPoints: 5 } as Navigator,
        innerWidth: 390,
        innerHeight: 844,
      }),
    ).toBe(true);

    vi.resetModules();
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    vi.stubGlobal('navigator', { maxTouchPoints: 0 });
    vi.stubGlobal('innerWidth', 1440);
    vi.stubGlobal('innerHeight', 900);
    try {
      const { needsOptInConfigurePreload } = await import('./flag-manifest.ts');
      expect(needsOptInConfigurePreload('', '/')).toBe(false);
      expect(needsOptInConfigurePreload('?flags=mobile-shell', '/')).toBe(true);
      expect(needsOptInConfigurePreload('?flags=no-mobile-shell', '/')).toBe(false);

      vi.stubGlobal('matchMedia', (q: string) => ({ matches: q === '(pointer: coarse)' }));
      expect(needsOptInConfigurePreload('', '/')).toBe(true);
      expect(needsOptInConfigurePreload('?flags=no-mobile-shell', '/')).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
