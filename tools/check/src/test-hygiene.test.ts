import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  checkDynamicImportTeardownInSource,
  checkSoftwareWebGpuSkipsInSource,
  checkSpeedupRatioAssertionsInSource,
  checkTestHygiene,
  collectImportedWebFlagModules,
  flagSourceHasDynamicImport,
} from './test-hygiene.ts';

const repo = resolve(import.meta.dirname, '../../..');

describe('test-hygiene Gate 1: no software WebGPU test skips (#2528/#2575)', () => {
  it('flags direct, aliased, helper, tierForAdapter, skipIf, and ternary software-adapter skips', () => {
    const badSamples: Array<{ name: string; src: string }> = [
      {
        name: 'direct if (!adapter || isSoftwareWebGpuAdapter(adapter)) return t.skip()',
        src: `
          import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
          it('gpu test', async (t) => {
            const adapter = await navigator.gpu?.requestAdapter();
            if (!adapter || isSoftwareWebGpuAdapter(adapter)) return t.skip();
          });
        `,
      },
      {
        name: 'aliased boolean variable in block if',
        src: `
          import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
          it('gpu test', async (t) => {
            const adapter = await navigator.gpu?.requestAdapter();
            const isSoft = isSoftwareWebGpuAdapter(adapter);
            if (isSoft) {
              t.skip();
              return;
            }
          });
        `,
      },
      {
        name: 'negated hardwareGpu alias',
        src: `
          import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
          it('gpu test', async (ctx) => {
            const hardwareGpu = !isSoftwareWebGpuAdapter(adapter);
            if (!hardwareGpu) return ctx.skip();
          });
        `,
      },
      {
        name: 'it.skipIf conditioned on isSoftwareWebGpuAdapter',
        src: `
          import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
          it.skipIf(isSoftwareWebGpuAdapter(adapter))('gpu test', () => {});
        `,
      },
      {
        name: 't.skip(isSoftware) argument condition',
        src: `
          import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
          const software = isSoftwareWebGpuAdapter(adapter);
          it('gpu test', (t) => { t.skip(software); });
        `,
      },
      {
        name: 'async helper returning isSoftwareWebGpuAdapter',
        src: `
          import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
          async function isSoftwareWebGpu() {
            return isSoftwareWebGpuAdapter(await navigator.gpu?.requestAdapter());
          }
          it('gpu test', async (t) => {
            if (await isSoftwareWebGpu()) return t.skip();
          });
        `,
      },
      {
        name: 'destructured object property from getWebGpuTier',
        src: `
          import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
          async function getTier() {
            return { available: true, software: isSoftwareWebGpuAdapter(adapter) };
          }
          it('gpu test', async (t) => {
            const { available, software } = await getTier();
            if (!available || software) return t.skip();
          });
        `,
      },
      {
        name: 'tierForAdapter(adapter).software skip',
        src: `
          import { tierForAdapter } from '../testing/software-adapter.ts';
          it('gpu test', async (t) => {
            const tier = tierForAdapter(adapter);
            if (tier.software) return t.skip();
          });
        `,
      },
      {
        name: 'short-circuit logical && skip',
        src: `
          import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
          it('gpu test', async (t) => {
            isSoftwareWebGpuAdapter(adapter) && t.skip();
          });
        `,
      },
    ];

    for (const sample of badSamples) {
      const errs = checkSoftwareWebGpuSkipsInSource('pkg/foo.browser.test.ts', sample.src);
      expect(errs, sample.name).toHaveLength(1);
      expect(errs[0], sample.name).toContain('skipping a browser test on software WebGPU');
    }
  });

  it('allows gating GPU timing assertions, timestamp-query, quality tiers, warmupSkip, and missing-adapter skips', () => {
    const validSrc = `
      import { isSoftwareWebGpuAdapter, tierForAdapter } from '../testing/software-adapter.ts';
      // Comment mentioning if (isSoftwareWebGpuAdapter(adapter)) return t.skip();
      async function getWebGpuTier() {
        const adapter = await navigator.gpu?.requestAdapter();
        if (!adapter) return { available: false, software: false };
        return { available: true, software: isSoftwareWebGpuAdapter(adapter) };
      }
      it('runs on SwiftShader and gates only hardware GPU timing assertions', async (t) => {
        const adapter = await navigator.gpu?.requestAdapter();
        if (!adapter) return t.skip();
        const isSoftware = isSoftwareWebGpuAdapter(adapter);
        const hardwareGpu = !isSoftwareWebGpuAdapter(adapter);
        const hasTs = hardwareGpu && adapter.features.has('timestamp-query');
        const quality = isSoftwareWebGpuAdapter(adapter) ? 'low' : 'high';
        const limitMs = isSoftware ? 25 : 1.5;
        const warmupSkip = isSoftware ? 1 : 4;
        const tier = tierForAdapter(adapter);
        const { available } = await getWebGpuTier();
        if (!available) return t.skip();
        if (!isSoftwareWebGpuAdapter(adapter) && hasTs) {
          expect(gpuMs).toBeLessThan(limitMs);
        }
        if (hardwareGpu && timesMs.length > 0) {
          expect(p50).toBeLessThan(10);
        }
        void [quality, warmupSkip, tier.software];
      });
    `;
    expect(checkSoftwareWebGpuSkipsInSource('pkg/good.browser.test.ts', validSrc)).toEqual([]);
  });
});

describe('test-hygiene Gate 2: no relative wall-clock speedup-ratio assertions (#2609 Rule 9)', () => {
  it('flags speedup identifiers, inline timing ratios, derived ratio vars, and wasm-vs-ts timing comparisons', () => {
    const badSamples: Array<{ name: string; src: string }> = [
      {
        name: 'expect(speedup).toBeGreaterThan(1.3)',
        src: `
          const speedup = tsB.ms / wasmB.ms;
          expect(speedup).toBeGreaterThan(1.3);
        `,
      },
      {
        name: 'expect(batchSpeedup).toBeGreaterThanOrEqual(2)',
        src: `
          const batchSpeedup = ts.normalisedMs / wasm.normalisedMs;
          expect(batchSpeedup).toBeGreaterThanOrEqual(2);
        `,
      },
      {
        name: 'expect(mWasm.normalisedMs).toBeLessThan(mTs.normalisedMs)',
        src: `
          const mWasm = await measureBudget(() => runWasm());
          const mTs = await measureBudget(() => runTs());
          expect(mWasm.normalisedMs).toBeLessThan(mTs.normalisedMs);
        `,
      },
      {
        name: 'expect(wasmMs).toBeLessThan(tsMs)',
        src: `
          expect(wasmMs).toBeLessThan(tsMs);
        `,
      },
      {
        name: 'expect(tsMs).toBeGreaterThan(wasmMs)',
        src: `
          expect(tsMs).toBeGreaterThan(wasmMs);
        `,
      },
      {
        name: 'inline division expect(mTs.ms / mWasm.ms).toBeGreaterThan(1.5)',
        src: `
          const mWasm = await measureBudget(() => runWasm());
          const mTs = await measureBudget(() => runTs());
          expect(mTs.ms / mWasm.ms).toBeGreaterThan(1.5);
        `,
      },
      {
        name: 'renamed ratio var derived from measureBudget results',
        src: `
          const mWasm = await measureBudget(() => runWasm());
          const mTs = await measureBudget(() => runTs());
          const ratio = mTs.normalisedMs / Math.max(1e-6, mWasm.normalisedMs);
          expect(ratio).toBeGreaterThan(1.2);
        `,
      },
      {
        name: 'derived per-item timing vars compared against each other',
        src: `
          const mWasm = await measureBudget(() => runWasm());
          const mTs = await measureBudget(() => runTs());
          const a = mWasm.normalisedMs / 100;
          const b = mTs.normalisedMs / 100;
          expect(a).toBeLessThanOrEqual(b);
        `,
      },
    ];

    for (const sample of badSamples) {
      const errs = checkSpeedupRatioAssertionsInSource('pkg/wasm.test.ts', sample.src);
      expect(errs, sample.name).toHaveLength(1);
      expect(errs[0], sample.name).toContain('flaky relative wall-clock speedup-ratio assertion');
    }
  });

  it('allows constant Rule-9 10x caps, runnerFactor scaling, byte-size checks, contrast ratios, and console speedup logs', () => {
    const validSrc = `
      // Comment mentioning expect(speedup).toBeGreaterThan(2);
      const mWasm = await measureBudget(() => runWasm());
      const mTs = await measureBudget(() => runTs());
      const speedup = mTs.ms / Math.max(1e-6, mWasm.ms);
      console.info(\`speedup=\${speedup.toFixed(2)}x\`);
      expect(mWasm.normalisedMs).toBeLessThan(40);
      expect(mWasm.normalisedMs / 100).toBeLessThan(0.15);
      expect(mWasm.ms).toBeLessThan(5.0 * mWasm.runnerFactor);
      expect(mWasm.ms).toBeGreaterThan(0);
      expect(bytes.byteLength).toBeGreaterThan(0);
      expect(wasmBytes.byteLength).toBeLessThanOrEqual(4096);
      const ratio = contrastRatio(fg, bg);
      expect(ratio).toBeGreaterThanOrEqual(4.5);
      expect(defaultBindings.speedUp).toEqual(['Equal']);
    `;
    expect(checkSpeedupRatioAssertionsInSource('pkg/good.test.ts', validSrc)).toEqual([]);
  });
});

describe('test-hygiene Gate 3: boot imports', () => {
  const rel = 'apps/web/src/integration/boot.test.ts';
  const check = (src: string, path = rel) =>
    checkDynamicImportTeardownInSource(path, src, () => false);

  it.each(['startApp', 'startBareRingView', 'attachLazyInput'])(
    'requires a drain for %s',
    (name) => {
      const src = `// await vi.dynamicImportSettled();\n${name} (options);`;
      const errors = check(src);
      expect(errors).toHaveLength(1);
      expect(errors[0]).toContain(`${rel}:2: calls ${name}`);
      expect(errors[0]).toContain('await vi.dynamicImportSettled()');
      expect(check(`${src}\nafterEach(async () => { await vi.dynamicImportSettled(); });`)).toEqual(
        [],
      );
      expect(check(src, 'apps/web/src/boot.browser.test.ts')).toEqual([]);
      expect(check(src, 'packages/demo/src/boot.test.ts')).toEqual([]);
    },
  );

  it('ignores mentions and identifiers that are not calls', () => {
    expect(
      check(
        `import { startApp } from '../app.ts'; // startApp()\nconst label = 'startBareRingView()'; restartApp();`,
      ),
    ).toEqual([]);
  });

  it('distinguishes mocked input loading from the other imports triggered by app boot', () => {
    const mock = `vi.mock('../input-boot.ts', () => ({}));`;
    expect(check(`${mock}\nconst ctrl = attachLazyInput(opts); await ctrl.ready;`)).toEqual([]);
    expect(check(`${mock}\nstartApp(opts);`)).toHaveLength(1);
    const attach = 'const ctrl = attachLazyInput(opts);';
    expect(check(`// ${mock}\n${attach} await ctrl.ready;`)).toHaveLength(1);
    expect(check(`${mock}\n${attach} await other.ready;`)).toHaveLength(1);
    expect(check(`${mock}\n${attach} await ctrl.ready; attachLazyInput(opts);`)).toHaveLength(1);
    expect(check(`${mock}\n{ ${attach} } { ${attach} await ctrl.ready; }`)).toHaveLength(1);
  });
});

describe('test-hygiene Gate 3: lazy flag .apply( must await vi.dynamicImportSettled() (#4662/#4723)', () => {
  const LAZY = new Set(['apps/web/src/flags/lazy.ts', 'apps/web/src/flags/other-lazy.ts']);
  const isLazy = (flagRel: string): boolean => LAZY.has(flagRel);

  it('flags static, sibling, aliased-loop, and dynamic-import flag applies that never settle lazy imports', () => {
    const badSamples: Array<{ name: string; rel: string; src: string }> = [
      {
        name: 'feature dir test applying ../flags/lazy.ts default export',
        rel: 'apps/web/src/lazy-feature/boot.test.ts',
        src: `
          import { describe, expect, it } from 'vitest';
          import lazyFlag from '../flags/lazy.ts';
          it('applies', () => {
            const stop = lazyFlag.apply?.({ spec } as never);
            stop?.();
          });
        `,
      },
      {
        name: 'flags dir test applying sibling ./lazy.ts',
        rel: 'apps/web/src/flags/lazy.test.ts',
        src: `
          import lazyFlag, { LAZY_FLAG } from './lazy.ts';
          it('applies', () => { lazyFlag.apply(app); expect(LAZY_FLAG).toBe('lazy'); });
        `,
      },
      {
        name: 'aliased loop receiver over two lazy flags',
        rel: 'apps/web/src/flags/pair.test.ts',
        src: `
          import lazyFlag from './lazy.ts';
          import otherLazyFlag from './other-lazy.ts';
          it('applies both', () => {
            for (const flagObj of [lazyFlag, otherLazyFlag]) flagObj.apply?.(app)?.();
          });
        `,
      },
      {
        name: 'dynamic import of the flag module',
        rel: 'apps/web/src/lazy-feature/dyn.test.ts',
        src: `
          it('applies', async () => {
            const { default: flag } = await import('../flags/lazy.ts');
            flag.apply?.(app);
          });
        `,
      },
      {
        name: 'dynamicImportSettled mentioned only in a comment',
        rel: 'apps/web/src/lazy-feature/comment.test.ts',
        src: `
          import lazyFlag from '../flags/lazy.ts';
          // TODO: await vi.dynamicImportSettled();
          it('applies', () => { lazyFlag.apply?.(app); });
        `,
      },
    ];

    for (const sample of badSamples) {
      const errs = checkDynamicImportTeardownInSource(sample.rel, sample.src, isLazy);
      expect(errs, sample.name).toHaveLength(1);
      expect(errs[0], sample.name).toContain('vi.dynamicImportSettled()');
      expect(errs[0], sample.name).toContain('#4662/#4723');
      expect(errs[0], sample.name).toMatch(new RegExp(`^${sample.rel}:\\d+: `));
    }

    const pairErrs = checkDynamicImportTeardownInSource(
      'apps/web/src/flags/pair.test.ts',
      badSamples[2]?.src ?? '',
      isLazy,
    );
    expect(pairErrs[0]).toContain('[lazy.ts, other-lazy.ts]');
  });

  it('allows settled tests, synchronous flags, browser tests, non-web packages, and unrelated Function#apply', () => {
    const goodSamples: Array<{ name: string; rel: string; src: string }> = [
      {
        name: 'top-level afterEach awaiting vi.dynamicImportSettled()',
        rel: 'apps/web/src/lazy-feature/boot.test.ts',
        src: `
          import { afterEach, it, vi } from 'vitest';
          import lazyFlag from '../flags/lazy.ts';
          afterEach(async () => { await vi.dynamicImportSettled(); });
          it('applies', () => { lazyFlag.apply?.(app); });
        `,
      },
      {
        name: 'synchronous flag module (no dynamic import)',
        rel: 'apps/web/src/flags/sync.test.ts',
        src: `
          import syncFlag from './sync.ts';
          it('applies', () => { syncFlag.apply?.(app); });
        `,
      },
      {
        name: 'browser test is out of scope (real Chromium worker)',
        rel: 'apps/web/src/lazy-feature/boot.browser.test.ts',
        src: `
          import lazyFlag from '../flags/lazy.ts';
          it('applies', () => { lazyFlag.apply?.(app); });
        `,
      },
      {
        name: 'non-web package test is out of scope',
        rel: 'packages/ui/src/lazy.test.ts',
        src: `
          import lazyFlag from '../../../apps/web/src/flags/lazy.ts';
          it('applies', () => { lazyFlag.apply?.(app); });
        `,
      },
      {
        name: 'lazy flag imported for its constant only; apply mentioned only in a comment',
        rel: 'apps/web/src/lazy-feature/const.test.ts',
        src: `
          import { LAZY_FLAG } from '../flags/lazy.ts';
          // lazyFlag.apply?.(app) is covered in lazy.test.ts
          it('names', () => { expect(LAZY_FLAG).toBe('lazy'); });
        `,
      },
      {
        name: 'Function.prototype.apply with no flag import',
        rel: 'apps/web/src/util/spread.test.ts',
        src: `
          import { spread } from './spread.ts';
          it('spreads', () => { expect(Math.max.apply(null, [1, 2])).toBe(2); void spread; });
        `,
      },
    ];

    for (const sample of goodSamples) {
      expect(
        checkDynamicImportTeardownInSource(sample.rel, sample.src, isLazy),
        sample.name,
      ).toEqual([]);
    }
  });

  it('resolves only direct apps/web/src/flags/<name>.ts modules and detects real dynamic import() calls', () => {
    const src = `
      import a from '../flags/lazy.ts';
      import type { FeatureFlag } from '../skeleton/flags.ts';
      import b, { C } from '../flags/sync.ts';
      export { d } from '../flags/other-lazy.ts';
      import e from '../flags/nested/deep.ts';
      import f from '../flags/lazy.test.ts';
      import g from '@arcward/core';
      const h = await import('../flags/dyn.ts');
    `;
    expect(collectImportedWebFlagModules('apps/web/src/feature/x.test.ts', src)).toEqual([
      'apps/web/src/flags/dyn.ts',
      'apps/web/src/flags/lazy.ts',
      'apps/web/src/flags/other-lazy.ts',
      'apps/web/src/flags/sync.ts',
    ]);
    expect(
      collectImportedWebFlagModules('apps/web/src/flags/x.test.ts', `import y from './y.ts';`),
    ).toEqual(['apps/web/src/flags/y.ts']);

    expect(
      flagSourceHasDynamicImport(`void import('../lazy/boot.ts').then((m) => m.attach(app));`),
    ).toBe(true);
    expect(
      flagSourceHasDynamicImport(`import { obs } from '@arcward/obs';\nexport default {};`),
    ).toBe(false);
    expect(
      flagSourceHasDynamicImport(`// lazily import('../x.ts') later\nconst s = "import('y')";`),
    ).toBe(false);
  });
});

describe('checkTestHygiene workspace integration', () => {
  it('reports Gate 3 for an unsettled lazy-flag Node test but not for a settled sibling or a synchronous flag', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'arcward-test-hygiene-g3-'));
    try {
      mkdirSync(join(tmp, 'apps/web/src/flags'), { recursive: true });
      mkdirSync(join(tmp, 'apps/web/src/lazy'), { recursive: true });
      writeFileSync(
        join(tmp, 'apps/web/src/flags/lazy.ts'),
        `export default { name: 'lazy', apply() { void import('../lazy/boot.ts'); return () => {}; } };\n`,
      );
      writeFileSync(
        join(tmp, 'apps/web/src/flags/sync.ts'),
        `export default { name: 'sync', apply() { return () => {}; } };\n`,
      );
      writeFileSync(
        join(tmp, 'apps/web/src/lazy/unsettled.test.ts'),
        `import lazyFlag from '../flags/lazy.ts';\nit('a', () => { lazyFlag.apply?.(app); });\n`,
      );
      writeFileSync(
        join(tmp, 'apps/web/src/lazy/settled.test.ts'),
        `import { afterEach, vi } from 'vitest';\nimport lazyFlag from '../flags/lazy.ts';\nafterEach(async () => { await vi.dynamicImportSettled(); });\nit('a', () => { lazyFlag.apply?.(app); });\n`,
      );
      writeFileSync(
        join(tmp, 'apps/web/src/flags/sync.test.ts'),
        `import syncFlag from './sync.ts';\nit('a', () => { syncFlag.apply?.(app); });\n`,
      );
      const errs = checkTestHygiene(tmp);
      expect(errs).toHaveLength(1);
      expect(errs[0]).toContain('apps/web/src/lazy/unsettled.test.ts:2:');
      expect(errs[0]).toContain('[lazy.ts]');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('scans a synthetic workspace and reports both Gate 1 and Gate 2 violations while ignoring non-test files', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'arcward-test-hygiene-'));
    try {
      mkdirSync(join(tmp, 'packages/demo/src'), { recursive: true });
      writeFileSync(
        join(tmp, 'packages/demo/src/bad.browser.test.ts'),
        `
        import { isSoftwareWebGpuAdapter } from './sw.ts';
        it('x', async (t) => {
          if (isSoftwareWebGpuAdapter(adapter)) return t.skip();
        });
        `,
      );
      writeFileSync(
        join(tmp, 'packages/demo/src/bad.test.ts'),
        `
        expect(speedup).toBeGreaterThan(1.5);
        `,
      );
      // Non-test file must be ignored.
      writeFileSync(
        join(tmp, 'packages/demo/src/runtime.ts'),
        `
        export function helper() {
          if (isSoftwareWebGpuAdapter(adapter)) return t.skip();
          expect(speedup).toBeGreaterThan(1.5);
        }
        `,
      );
      const errs = checkTestHygiene(tmp);
      expect(errs).toHaveLength(2);
      expect(errs.some((e) => e.includes('bad.browser.test.ts'))).toBe(true);
      expect(errs.some((e) => e.includes('bad.test.ts'))).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('passes cleanly across the live repository with zero allowlist entries', () => {
    expect(checkTestHygiene(repo)).toEqual([]);
  });
});
