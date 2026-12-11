import { afterEach, describe, expect, it, vi } from 'vitest';
import { readCpuPerformance, reportCpuPerformance } from './cpu-performance.ts';
import { yieldAnimationFrame, yieldToMain } from './frame-yield.ts';
import {
  buildSpeculationRules,
  buildSpeculationRulesJson,
  injectSpeculationRules,
  SPECULATION_RULES_ATTR,
  SPECULATION_RULES_ID,
  shouldInjectSpeculationRules,
} from './speculation-rules.ts';

describe('Chrome performance capabilities Slice 1 (#4797)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe('scheduler.yield() in frame-yield.ts', () => {
    it('prefers globalThis.scheduler.yield() in yieldToMain() and yieldAnimationFrame()', async () => {
      const yieldMock = vi.fn(() => Promise.resolve());
      vi.stubGlobal('scheduler', { yield: yieldMock });

      await yieldToMain();
      expect(yieldMock).toHaveBeenCalledTimes(1);

      const rafMock = vi.fn((cb: FrameRequestCallback) => {
        cb(16);
        return 7;
      });
      vi.stubGlobal('requestAnimationFrame', rafMock);
      await yieldAnimationFrame();
      expect(rafMock).toHaveBeenCalledTimes(1);
      expect(yieldMock).toHaveBeenCalledTimes(2);
    });

    it('falls back cleanly to macrotask timers when scheduler.yield() is absent, throws, or rejects', async () => {
      vi.stubGlobal('scheduler', undefined);
      vi.stubGlobal('requestAnimationFrame', undefined);
      await expect(yieldToMain()).resolves.toBeUndefined();
      await expect(yieldAnimationFrame()).resolves.toBeUndefined();

      vi.stubGlobal('scheduler', {
        yield: () => {
          throw new Error('scheduler boom');
        },
      });
      await expect(yieldToMain()).resolves.toBeUndefined();
      await expect(yieldAnimationFrame()).resolves.toBeUndefined();

      vi.stubGlobal('scheduler', {
        yield: () => Promise.reject(new Error('scheduler rejected')),
      });
      await expect(yieldToMain()).resolves.toBeUndefined();
      await expect(yieldAnimationFrame()).resolves.toBeUndefined();
    });
  });

  describe('navigator.cpuPerformance telemetry helper', () => {
    it('reads valid integer tiers 0..4 and sanitizes unsupported or invalid values', () => {
      expect(readCpuPerformance({ cpuPerformance: 0, hardwareConcurrency: 4 })).toEqual({
        tier: 0,
        label: 'unknown',
        supported: true,
        hardwareConcurrency: 4,
      });
      expect(readCpuPerformance({ cpuPerformance: 1, hardwareConcurrency: 2 })).toEqual({
        tier: 1,
        label: 'low',
        supported: true,
        hardwareConcurrency: 2,
      });
      expect(readCpuPerformance({ cpuPerformance: 2, hardwareConcurrency: 8 })).toEqual({
        tier: 2,
        label: 'medium',
        supported: true,
        hardwareConcurrency: 8,
      });
      expect(readCpuPerformance({ cpuPerformance: 3, hardwareConcurrency: 10 })).toEqual({
        tier: 3,
        label: 'high',
        supported: true,
        hardwareConcurrency: 10,
      });
      expect(readCpuPerformance({ cpuPerformance: 4, hardwareConcurrency: 16 })).toEqual({
        tier: 4,
        label: 'ultra',
        supported: true,
        hardwareConcurrency: 16,
      });

      for (const bad of [undefined, null, -1, 5, 2.5, Number.NaN, 'high', {}]) {
        const res = readCpuPerformance({ cpuPerformance: bad, hardwareConcurrency: 8 });
        expect(res).toEqual({
          tier: 0,
          label: 'unknown',
          supported: false,
          hardwareConcurrency: 8,
        });
      }
    });

    it('emits client.cpu_performance via obs.event cleanly and isolates throwing sinks', () => {
      const events: Array<{ name: string; data: Record<string, unknown> }> = [];
      const res = reportCpuPerformance({
        navigator: { cpuPerformance: 3, hardwareConcurrency: 12 },
        obsEvent: (name, data) => events.push({ name, data }),
        force: true,
      });
      expect(res.tier).toBe(3);
      expect(events).toEqual([
        {
          name: 'client.cpu_performance',
          data: { tier: 3, label: 'high', supported: true, hardwareConcurrency: 12 },
        },
      ]);

      expect(() =>
        reportCpuPerformance({
          navigator: { cpuPerformance: 2, hardwareConcurrency: 4 },
          obsEvent: () => {
            throw new Error('sink boom');
          },
          force: true,
        }),
      ).not.toThrow();
    });
  });

  describe('progressive Speculation Rules injector', () => {
    it('gates cleanly on HTMLScriptElement.supports, saveData, /admin, and query opt-outs', () => {
      const supportsYes = (t: string) => t === 'speculationrules';
      const supportsNo = () => false;

      expect(shouldInjectSpeculationRules({ scriptSupports: supportsNo })).toBe(false);
      expect(
        shouldInjectSpeculationRules({
          scriptSupports: supportsYes,
          location: { pathname: '/r/amber-hollow', search: '' },
          navigator: { connection: { saveData: false } },
        }),
      ).toBe(true);
      expect(
        shouldInjectSpeculationRules({
          scriptSupports: supportsYes,
          location: { pathname: '/r/amber-hollow', search: '' },
          navigator: { connection: { saveData: true } },
        }),
      ).toBe(false);
      expect(
        shouldInjectSpeculationRules({
          scriptSupports: supportsYes,
          location: { pathname: '/admin/telemetry', search: '' },
        }),
      ).toBe(false);
      expect(
        shouldInjectSpeculationRules({
          scriptSupports: supportsYes,
          location: { pathname: '/r/amber-hollow', search: '?no-speculate=1' },
        }),
      ).toBe(false);
      expect(
        shouldInjectSpeculationRules({
          scriptSupports: supportsYes,
          location: { pathname: '/r/amber-hollow', search: '?speculate=0' },
        }),
      ).toBe(false);
    });

    it('injects one idempotent moderate-eagerness prefetch script targeting /r/* and /w/*', () => {
      const appended: Array<{
        type: string;
        textContent: string | null;
        attrs: Record<string, string>;
      }> = [];
      const fakeDoc = {
        head: {
          appendChild(node: unknown) {
            appended.push(node as (typeof appended)[number]);
            return node;
          },
        },
        querySelector(sel: string) {
          if (sel === `script[${SPECULATION_RULES_ATTR}="${SPECULATION_RULES_ID}"]`) {
            return appended[0] ?? null;
          }
          return null;
        },
        createElement() {
          const attrs: Record<string, string> = {};
          return {
            type: '',
            textContent: null as string | null,
            attrs,
            setAttribute(name: string, value: string) {
              attrs[name] = value;
            },
          };
        },
      };

      const opts = {
        document: fakeDoc,
        location: { pathname: '/r/amber-hollow', search: '' },
        navigator: { connection: { saveData: false } },
        scriptSupports: (t: string) => t === 'speculationrules',
      };

      expect(injectSpeculationRules(opts)).toBe(true);
      expect(injectSpeculationRules(opts)).toBe(true);
      expect(appended).toHaveLength(1);
      expect(appended[0]?.type).toBe('speculationrules');
      expect(appended[0]?.attrs[SPECULATION_RULES_ATTR]).toBe(SPECULATION_RULES_ID);
      expect(appended[0]?.textContent).toBe(buildSpeculationRulesJson());
      const parsed = JSON.parse(appended[0]?.textContent ?? '{}');
      expect(parsed).toEqual(buildSpeculationRules());
      expect(parsed.prefetch[0].eagerness).toBe('moderate');
      expect('prerender' in parsed).toBe(false);
    });
  });
});
