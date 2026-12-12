import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseFlags, type RingSpec } from '@arcward/core';
import { dayFractionAt, dayLengthS, timeForDayFraction } from '@arcward/light';
import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { appendKeptQueryExtras as transformAppendKeptQueryExtras } from '../instant-class-switch/transform.ts';
import { BARE_ROOT_LAZY_WORKER_FLAGS } from './bare-launcher-flags.ts';
import { BARE_ROOT_LAZY_WORKER_FLAGS as LAUNCHERS_BARE_FLAGS } from './bare-launchers.ts';
import { seedWorkerIfReady } from './lazy-detmath-seed.ts';
import { appendKeptQueryExtras } from './query-extras.ts';
import { startSkeleton, BARE_ROOT_LAZY_WORKER_FLAGS as WIRE_BARE_FLAGS } from './wire.ts';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');

function readRepoFile(rel: string): string {
  return readFileSync(resolve(REPO_ROOT, rel), 'utf8');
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
    const appImports = extractStaticValueImports(readRepoFile('apps/web/src/app.ts'));
    for (const forbidden of [
      './integration/detmath-seed.ts',
      './instant-class-switch/transform.ts',
      './gpu-help/text.ts',
      '@arcward/detmath',
      '@arcward/light',
      '@arcward/render',
      '@arcward/sim',
      '@arcward/ui',
      '@arcward/worldgen',
    ]) {
      expect(appImports, `app.ts must not statically import ${forbidden}`).not.toContain(forbidden);
    }

    const wireImports = extractStaticValueImports(readRepoFile('apps/web/src/skeleton/wire.ts'));
    for (const forbidden of ['./bare-launchers.ts', '../world.ts', '../craft/bridge.ts']) {
      expect(wireImports, `wire.ts must not statically import ${forbidden}`).not.toContain(
        forbidden,
      );
    }

    const launcherImports = extractStaticValueImports(
      readRepoFile('apps/web/src/skeleton/bare-launchers.ts'),
    );
    expect(launcherImports).not.toContain('../craft/bridge.ts');
  });

  it('isolates @arcward/light clock helpers from WASM/fault evaluators and @arcward/detmath elem from pow/trig payloads', () => {
    const clockImports = extractStaticValueImports(readRepoFile('packages/light/src/clock.ts'));
    for (const imp of clockImports) {
      expect(imp).not.toMatch(/wasm|faults|artificial|squares|orbital|sanitize/);
    }

    const elemImports = extractStaticValueImports(
      readRepoFile('packages/detmath/src/wasm/elem.ts'),
    );
    expect(elemImports).toContain('./bytes-elem.ts');
    for (const imp of elemImports) {
      expect(imp).not.toMatch(/bytes-(?:pow|rempio2|trig)|\.\/bytes\.ts|batch-common/);
    }

    // Check emitted dist chunk contains at most 1 embedded Wasm header (elem only) when built.
    const htmlPath = resolve(REPO_ROOT, 'apps/web/dist/index.html');
    if (existsSync(htmlPath)) {
      const html = readFileSync(htmlPath, 'utf8');
      const assetRefs = [...html.matchAll(/assets\/([^"']+\.js)/g)].map((m) => m[1] as string);
      let wasmHeaders = 0;
      for (const file of assetRefs) {
        const assetPath = resolve(REPO_ROOT, 'apps/web/dist/assets', file);
        if (!existsSync(assetPath)) continue;
        const js = readFileSync(assetPath, 'utf8');
        wasmHeaders += (js.match(/AGFzbQ/g) ?? []).length;
      }
      expect(wasmHeaders).toBeLessThanOrEqual(1);
    }
  });

  it('preserves exact @arcward/light dayFractionAt/timeForDayFraction/dayLengthS round-trip behavior', () => {
    const specs: RingSpec[] = [
      ringSpecFromName('amber-hollow', { ringClass: 'small' }).spec,
      ringSpecFromName('great-arch-test', { ringClass: 'great' }).spec,
      ringSpecFromName('art-test', {
        ringClass: 'oneill',
        light: {
          kind: 'artificial',
          artificial: { kind: 'track-sun', dayLengthS: 7200, phase: 0.4, condition: 0.85 },
        },
      }).spec,
      ringSpecFromName('axis-test', {
        ringClass: 'oneill',
        light: {
          kind: 'artificial',
          artificial: { kind: 'axis-line', dayLengthS: 3600, phase: 0.1, condition: 1 },
        },
      }).spec,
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
    await vi.dynamicImportSettled();
    expect(seedWorkerIfReady(second)).toBe(second);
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
});
