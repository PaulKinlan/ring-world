import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  checkSoftwareWebGpuSkipsInSource,
  checkSpeedupRatioAssertionsInSource,
  checkTestHygiene,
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

describe('checkTestHygiene workspace integration', () => {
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
