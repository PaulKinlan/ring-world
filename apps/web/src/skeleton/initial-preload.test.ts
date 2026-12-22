import { parseFlags, type RingSpec } from '@arcward/core';
import { dayFractionAt, dayLengthS, timeForDayFraction } from '@arcward/light';
import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRolldownChunkConfig } from '../../dev/rolldown-chunks.ts';
import { appendKeptQueryExtras as transformAppendKeptQueryExtras } from '../instant-class-switch/transform.ts';
import { BARE_ROOT_LAZY_WORKER_FLAGS } from './bare-launcher-flags.ts';
import { BARE_ROOT_LAZY_WORKER_FLAGS as LAUNCHERS_BARE_FLAGS } from './bare-launchers.ts';
import { DEFAULT_FLAGS_BY_GROUP, defaultEntries, defaultFlagsByGroup } from './default-flags.ts';
import { allFlags } from './flags.ts';
import { realGen0Host, seedWorkerIfReady } from './lazy-detmath-seed.ts';
import { appendKeptQueryExtras } from './query-extras.ts';
import { startSkeleton, BARE_ROOT_LAZY_WORKER_FLAGS as WIRE_BARE_FLAGS } from './wire.ts';

const RAW_SOURCES = {
  ...import.meta.glob(
    [
      '../main.ts',
      '../app.ts',
      './wire.ts',
      './bare-launchers.ts',
      './bare-launcher-flags.ts',
      './chunk-reload.ts',
      './frame-yield.ts',
      './default-flags.ts',
      './flag-manifest.ts',
      '../flags/ui-onboarding-and-privacy/mount.ts',
      '../mobile/quality/configure.ts',
    ],
    {
      eager: true,
      query: '?raw',
      import: 'default',
    },
  ),
  ...import.meta.glob(
    [
      '../../../../packages/light/src/clock.ts',
      '../../../../packages/light/src/index.ts',
      '../../../../packages/detmath/src/wasm/elem.ts',
      '../../../../packages/detmath/src/index.ts',
    ],
    {
      eager: true,
      query: '?raw',
      import: 'default',
    },
  ),
} as Record<string, string>;

function readSource(key: string): string {
  const source = RAW_SOURCES[key];
  expect(source, `missing raw source for ${key}`).toBeDefined();
  return source ?? '';
}

function extractStaticValueImports(source: string): string[] {
  const stripped = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  const specs: string[] = [];
  const re = /^\s*(?:import|export)\s+(?!type\b)([\s\S]*?)\s+from\s+['"]([^'"]+)['"]\s*;/gm;
  for (const match of stripped.matchAll(re)) {
    const clause = match[1]?.trim() ?? '';
    const spec = match[2] ?? '';
    if (clause.startsWith('{') && clause.endsWith('}')) {
      const bindings = clause
        .slice(1, -1)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      if (bindings.length > 0 && bindings.every((b) => /^type\s+/.test(b))) {
        continue;
      }
    }
    specs.push(spec);
  }
  return specs;
}

describe('initial HTML preload diet (#5374)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('keeps heavy modules off static value imports in app.ts, wire.ts, and bare-launchers.ts', () => {
    const appImports = extractStaticValueImports(readSource('../app.ts'));
    for (const forbidden of [
      './integration/detmath-seed.ts',
      './instant-class-switch/transform.ts',
      './gpu-help/text.ts',
      './perf-profiler/device.ts',
      './skeleton/boot-deferred.ts',
      '@arcward/detmath',
      '@arcward/light',
      '@arcward/render',
      '@arcward/sim',
      '@arcward/ui',
      '@arcward/worldgen',
    ]) {
      expect(appImports, `app.ts must not statically import ${forbidden}`).not.toContain(forbidden);
    }

    const mainImports = extractStaticValueImports(readSource('../main.ts'));
    for (const forbidden of [
      './build-info.ts',
      './sw-register.ts',
      './skeleton/boot-deferred.ts',
      './skeleton/cpu-performance.ts',
      './skeleton/speculation-rules.ts',
      './skeleton/stale-chunk.ts',
    ]) {
      expect(mainImports, `main.ts must not statically import ${forbidden}`).not.toContain(
        forbidden,
      );
    }

    const wireImports = extractStaticValueImports(readSource('./wire.ts'));
    for (const forbidden of [
      './bare-launchers.ts',
      './boot-deferred.ts',
      './crash-report.ts',
      './secondary-boot.ts',
      './stale-chunk.ts',
      './status-line.ts',
      '../world.ts',
      '../craft/bridge.ts',
      './flags.ts',
    ]) {
      expect(wireImports, `wire.ts must not statically import ${forbidden}`).not.toContain(
        forbidden,
      );
    }

    expect(extractStaticValueImports(readSource('./chunk-reload.ts'))).not.toContain(
      './stale-chunk.ts',
    );
    expect(extractStaticValueImports(readSource('./frame-yield.ts'))).not.toContain(
      './stale-chunk.ts',
    );
    expect(extractStaticValueImports(readSource('./bare-launcher-flags.ts'))).not.toContain(
      '../keyboard-guards.ts',
    );
    expect(
      extractStaticValueImports(readSource('../flags/ui-onboarding-and-privacy/mount.ts')),
    ).not.toContain('../../skeleton/stale-chunk.ts');
    expect(extractStaticValueImports(readSource('../mobile/quality/configure.ts'))).not.toContain(
      './unsupported.ts',
    );

    for (const rel of ['./default-flags.ts', './flag-manifest.ts']) {
      const imports = extractStaticValueImports(readSource(rel));
      expect(imports, `${rel} must not statically import ./flags.ts`).not.toContain('./flags.ts');
      expect(imports).not.toContain('virtual:arcward-default-flags-lazy');
      expect(imports).not.toContain('virtual:arcward-optin-flags-lazy');
    }

    const launcherImports = extractStaticValueImports(readSource('./bare-launchers.ts'));
    expect(launcherImports).not.toContain('../craft/bridge.ts');
  });

  it('isolates @arcward/light clock helpers from WASM/fault evaluators and @arcward/detmath elem from pow/trig payloads', () => {
    const clockImports = extractStaticValueImports(
      readSource('../../../../packages/light/src/clock.ts'),
    );
    for (const imp of clockImports) {
      expect(imp).not.toMatch(/wasm|faults|artificial|squares|orbital|sanitize/);
    }
    const lightIndex = readSource('../../../../packages/light/src/index.ts');
    expect(lightIndex).toContain("from './clock.ts'");

    const elemImports = extractStaticValueImports(
      readSource('../../../../packages/detmath/src/wasm/elem.ts'),
    );
    expect(elemImports).toContain('./bytes-elem.ts');
    for (const imp of elemImports) {
      expect(imp).not.toMatch(/bytes-(?:pow|rempio2|trig)|\.\/bytes\.ts|batch-common/);
    }
    const detmathIndex = readSource('../../../../packages/detmath/src/index.ts');
    expect(detmathIndex).toContain("from './wasm/elem.ts'");
  });

  it('preserves exact @arcward/light dayFractionAt/timeForDayFraction/dayLengthS round-trip behavior', () => {
    const oneillSpec = ringSpecFromName('art-test', { ringClass: 'oneill' }).spec;
    const specs: RingSpec[] = [
      ringSpecFromName('amber-hollow', { ringClass: 'small' }).spec,
      ringSpecFromName('great-arch-test', { ringClass: 'great' }).spec,
      {
        ...oneillSpec,
        light: {
          kind: 'artificial',
          artificial: { kind: 'track-sun', dayLengthS: 7200, phase: 0.4, condition: 0.85 },
        },
      },
      {
        ...oneillSpec,
        light: {
          kind: 'artificial',
          artificial: { kind: 'axis-line', dayLengthS: 3600, phase: 0.1, condition: 1 },
        },
      },
    ];
    for (const spec of specs) {
      expect(dayLengthS(spec)).toBeGreaterThan(0);
      for (const s of [0, spec.circumferenceM * 0.25, spec.circumferenceM * 0.7]) {
        for (const frac of [0, 0.25, 0.5, 0.75]) {
          const t = timeForDayFraction(spec, s, frac);
          const roundTrip = dayFractionAt(spec, s, t);
          const diff = Math.abs(roundTrip - frac);
          expect(Math.min(diff, 1 - diff)).toBeLessThan(1e-12);
        }
      }
    }
    expect(dayLengthS({} as RingSpec)).toBe(0);
    expect(dayFractionAt({} as RingSpec, Number.NaN, Number.NaN)).toBe(0);
    expect(timeForDayFraction({} as RingSpec, 0, 0.5)).toBe(0);
  });

  it('preserves BARE_ROOT_LAZY_WORKER_FLAGS and appendKeptQueryExtras re-export identity', () => {
    expect(BARE_ROOT_LAZY_WORKER_FLAGS).toBe(LAUNCHERS_BARE_FLAGS);
    expect(BARE_ROOT_LAZY_WORKER_FLAGS).toBe(WIRE_BARE_FLAGS);
    expect(appendKeptQueryExtras).toBe(transformAppendKeptQueryExtras);
    expect(
      appendKeptQueryExtras('/r/amber-hollow?class=small', {
        telemetry: 'off',
        quality: 'low',
        tour: true,
        hash: 'sec\x00tion',
      }),
    ).toBe('/r/amber-hollow?class=small&telemetry=off&q=low&tour=1#section');
  });

  it('lazily warms detmath worker seed module without blocking synchronous worker creation', async () => {
    const firstMsgs: unknown[] = [];
    const secondMsgs: unknown[] = [];
    const first = {
      postMessage(msg: unknown) {
        firstMsgs.push(msg);
      },
    };
    const second = {
      postMessage(msg: unknown) {
        secondMsgs.push(msg);
      },
    };

    expect(seedWorkerIfReady(first)).toBe(first);
    expect(realGen0Host(first as unknown as Worker)).toBeUndefined();
    await vi.dynamicImportSettled();
    expect(seedWorkerIfReady(second, true)).toBe(second);
    expect(realGen0Host(second as unknown as Worker)).toBe(second);
    expect(secondMsgs.length).toBe(1);
    const seedMsg = secondMsgs[0] as { __arcwardDetmathSeed?: boolean; modules?: unknown };
    expect(seedMsg.__arcwardDetmathSeed).toBe(true);
    expect(seedMsg.modules).toBeDefined();
  });

  it('tears down cleanly if skeleton.stop() fires before lazy bare-launchers resolves', async () => {
    vi.stubGlobal('addEventListener', () => {});
    vi.stubGlobal('removeEventListener', () => {});
    const sent: unknown[] = [];
    const canvas = {
      width: 320,
      height: 200,
      style: {},
      tabIndex: 0,
      parentElement: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      setAttribute: () => {},
      getBoundingClientRect: () => ({ width: 320, height: 200, left: 0, top: 0 }),
      transferControlToOffscreen: () => ({ width: 320, height: 200 }),
    } as unknown as HTMLCanvasElement;
    const message = {
      hidden: true,
      textContent: '',
      dataset: {},
      setAttribute: () => {},
      removeAttribute: () => {},
    } as unknown as HTMLElement;

    const sk = startSkeleton(
      {
        canvas,
        message,
        hasWebGPU: true,
        sharedMemory: false,
        hud: true,
        location: {
          pathname: '/r/amber-hollow',
          search: '?flags=ui-onboarding-and-privacy',
          hash: '',
        },
        history: { state: null, replaceState: () => {} },
        workers: () =>
          ({
            addEventListener: () => {},
            removeEventListener: () => {},
            postMessage: (m: unknown) => sent.push(m),
            terminate: () => {},
          }) as unknown as Worker,
        genWorkers: 1,
        reload: null,
      },
      [
        {
          name: 'ui-onboarding-and-privacy',
          task: 'ui-onboarding-and-privacy',
          turnsOn: 'Onboarding UI',
        },
      ],
    );

    sk.stop();
    const ok = await sk.applied;
    expect(ok).toBe(false);
    await vi.dynamicImportSettled();
    expect(parseFlags('?flags=ui-onboarding-and-privacy').has('ui-onboarding-and-privacy')).toBe(
      true,
    );
  });

  it('keeps virtual flag manifest 100% consistent with allFlags() and lazily preloads opt-in configure flags (#5374)', async () => {
    // A fresh module: test files share a process, and the manifest remembers the flags it has loaded.
    vi.resetModules();
    const {
      bootFlagPlaceholders,
      needsOptInConfigurePreload,
      preloadOptInConfigureFlags,
      resolveActiveLazyFlags,
    } = await import('./flag-manifest.ts');
    const liveFlags = allFlags();
    expect(DEFAULT_FLAGS_BY_GROUP).toEqual(defaultFlagsByGroup(defaultEntries(liveFlags)));

    const placeholders = bootFlagPlaceholders();
    expect(placeholders.map((f) => f.name)).toEqual(liveFlags.map((f) => f.name));
    expect(placeholders.filter((f) => f.defaultEnabled === true).map((f) => f.name)).toEqual(
      liveFlags.filter((f) => f.defaultEnabled === true).map((f) => f.name),
    );
    expect(placeholders.filter((f) => f.replacesSkeletonHud === true).map((f) => f.name)).toEqual(
      liveFlags.filter((f) => f.replacesSkeletonHud === true).map((f) => f.name),
    );

    expect(needsOptInConfigurePreload('')).toBe(false);
    expect(needsOptInConfigurePreload('?class=small&t=0.4')).toBe(false);
    expect(needsOptInConfigurePreload('?flags=debug-grid')).toBe(false);
    expect(needsOptInConfigurePreload('?flags=copy-snapshots,keyboard-look')).toBe(false);
    expect(needsOptInConfigurePreload('?flags=no-ringworld-flight')).toBe(false);
    expect(needsOptInConfigurePreload('?flags=ringworld-flight')).toBe(true);
    const copyPlaceholder = placeholders.find((f) => f.name === 'copy-snapshots');
    expect(typeof copyPlaceholder?.configure).toBe('function');

    // Resolving a default apply()-only flag (craft) must not require loading opt-in configure flags:
    const craftStub = placeholders.find((f) => f.name === 'craft');
    expect(craftStub).toBeDefined();
    if (craftStub) {
      const [resolvedCraft] = await resolveActiveLazyFlags([craftStub]);
      expect(resolvedCraft?.name).toBe('craft');
      expect(typeof resolvedCraft?.apply).toBe('function');
    }
    expect(needsOptInConfigurePreload('?flags=ringworld-flight')).toBe(true);

    await preloadOptInConfigureFlags('?flags=ringworld-flight');
    expect(needsOptInConfigurePreload('?flags=ringworld-flight')).toBe(false);
    const flightFlag = bootFlagPlaceholders().find((f) => f.name === 'ringworld-flight');
    expect(typeof flightFlag?.configure).toBe('function');
  });

  it('preloads only mobile-shell on coarse-pointer cold boot without downloading default-flags-lazy', async () => {
    vi.resetModules();
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q === '(pointer: coarse)' }));
    const manifest = await import('./flag-manifest.ts');
    expect(manifest.needsOptInConfigurePreload('')).toBe(true);

    await manifest.preloadOptInConfigureFlags('');
    expect(manifest.needsOptInConfigurePreload('')).toBe(false);

    const after = manifest.bootFlagPlaceholders();
    const mobileShell = after.find((f) => f.name === 'mobile-shell');
    expect(typeof mobileShell?.configure).toBe('function');

    // Other default apply-only flags (e.g. audio-soundscape / world-screens) remain unresolved stubs.
    const worldScreens = after.find((f) => f.name === 'world-screens');
    expect(worldScreens?.apply).toBeUndefined();
  });

  it('folds content ring/star-classes JSON and classify-fatal into boot-shell while keeping unsupported.ts lazy (#6876)', () => {
    const cfg = createRolldownChunkConfig('main');
    const bootShell = cfg.groups?.find((g) => g.name === 'boot-shell');
    expect(bootShell?.test).toBeInstanceOf(RegExp);
    const re = bootShell?.test as RegExp;
    expect(re.test('/repo/packages/content/src/ring-classes/yellow.json')).toBe(true);
    expect(re.test('/repo/packages/content/src/star-classes/amber.json')).toBe(true);
    expect(re.test('/repo/apps/web/src/mobile/quality/classify-fatal.ts')).toBe(true);
    expect(re.test('/repo/apps/web/src/mobile/quality/configure.ts')).toBe(true);
    expect(re.test('/repo/apps/web/src/mobile/quality/unsupported.ts')).toBe(false);
  });
});
