import { afterEach, describe, expect, it, vi } from 'vitest';
import { readCpuPerformance, reportCpuPerformance } from './cpu-performance.ts';
import {
  createBudgetedYieldQueue,
  mountLazyFlag,
  scheduleIdleTask,
  yieldAnimationFrame,
  yieldToMain,
} from './frame-yield.ts';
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

  describe('budgeted yield queue and lazy flag mounter (#5078)', () => {
    it('runs fast jobs under the 8 ms slice budget synchronously, then yields subsequent jobs FIFO', async () => {
      let nowMs = 100;
      let yieldCalls = 0;
      let resumeDrain: (() => void) | undefined;
      const q = createBudgetedYieldQueue({
        budgetMs: 8,
        now: () => nowMs,
        yieldFn: () => {
          yieldCalls += 1;
          return new Promise<void>((resolve) => {
            resumeDrain = resolve;
          });
        },
      });

      const order: string[] = [];
      // First job takes 2 ms (< 8 ms budget): runs synchronously without queueing.
      q.enqueue(() => {
        nowMs += 2;
        order.push('fast-1');
      });
      expect(order).toEqual(['fast-1']);
      expect(yieldCalls).toBe(0);

      // Flush turn-reset microtask so a fresh slice starts, then simulate a 9 ms job exceeding 8 ms.
      await Promise.resolve();
      q.enqueue(() => {
        nowMs += 9;
        order.push('heavy-2');
      });
      expect(order).toEqual(['fast-1', 'heavy-2']);

      // Enqueue two more jobs in the same overloaded turn: must queue and yield before draining.
      q.enqueue(() => {
        nowMs += 1;
        order.push('queued-3');
      });
      q.enqueue(() => {
        nowMs += 1;
        order.push('queued-4');
      });
      expect(order).toEqual(['fast-1', 'heavy-2']);
      expect(q.pendingCount()).toBe(2);
      expect(yieldCalls).toBe(1);

      resumeDrain?.();
      for (let i = 0; i < 4; i++) await Promise.resolve();
      expect(order).toEqual(['fast-1', 'heavy-2', 'queued-3', 'queued-4']);
      expect(q.pendingCount()).toBe(0);
    });

    it('alwaysYieldBeforeJob yields before every task, respects cancellation, and isolates errors', async () => {
      let yieldCalls = 0;
      const q = createBudgetedYieldQueue({
        alwaysYieldBeforeJob: true,
        budgetMs: 8,
        yieldFn: () => {
          yieldCalls += 1;
          return Promise.resolve();
        },
      });

      const order: string[] = [];
      const errors: unknown[] = [];
      let cancelSecond = false;
      q.enqueue(
        () => {
          order.push('first');
          throw new Error('job boom');
        },
        { onError: (err) => errors.push(err) },
      );
      q.enqueue(
        () => {
          order.push('second-should-skip');
        },
        { isCanceled: () => cancelSecond },
      );
      q.enqueue(() => {
        order.push('third');
      });

      expect(order).toEqual([]);
      cancelSecond = true;

      for (let i = 0; i < 6; i++) {
        await Promise.resolve();
      }
      expect(order).toEqual(['first', 'third']);
      expect(errors).toHaveLength(1);
      expect(yieldCalls).toBeGreaterThanOrEqual(1);
    });

    it('mountLazyFlag mounts resolved modules, honors isStopped, and isolates errors', async () => {
      const mounted: string[] = [];
      mountLazyFlag(
        () => Promise.resolve({ attach: () => 'ok' }),
        (mod) => {
          mounted.push(mod.attach());
        },
      );
      for (let i = 0; i < 4; i++) await Promise.resolve();
      expect(mounted).toEqual(['ok']);

      let stopped = false;
      let releaseLoader!: (v: { attach: () => string }) => void;
      mountLazyFlag(
        () =>
          new Promise<{ attach: () => string }>((resolve) => {
            releaseLoader = resolve;
          }),
        (mod) => {
          mounted.push(mod.attach());
        },
        { isStopped: () => stopped },
      );
      stopped = true;
      releaseLoader({ attach: () => 'skipped' });
      for (let i = 0; i < 4; i++) await Promise.resolve();
      expect(mounted).toEqual(['ok']);

      const caught: unknown[] = [];
      mountLazyFlag(
        () => Promise.reject(new Error('load failed')),
        () => {
          mounted.push('unreachable');
        },
        { onError: (err) => caught.push(err) },
      );
      for (let i = 0; i < 4; i++) await Promise.resolve();
      expect(mounted).toEqual(['ok']);
      expect(caught).toHaveLength(1);
    });

    it('createBudgetedYieldQueue runs priority:"high" tasks ahead of queued normal tasks while preserving FIFO within each tier (#5620)', async () => {
      const order: string[] = [];
      let releaseYield!: () => void;
      const q = createBudgetedYieldQueue({
        alwaysYieldBeforeJob: true,
        yieldFn: () =>
          new Promise<void>((resolve) => {
            releaseYield = resolve;
          }),
      });

      q.enqueue(() => order.push('normal-1'));
      q.enqueue(() => order.push('normal-2'));
      q.enqueue(() => order.push('high-1'), { priority: 'high' });
      q.enqueue(() => order.push('normal-3'));
      q.enqueue(() => order.push('high-2'), { priority: 'high' });

      expect(order).toEqual([]);
      for (let i = 0; i < 5; i++) {
        releaseYield();
        await Promise.resolve();
        await Promise.resolve();
      }
      expect(order).toEqual(['high-1', 'high-2', 'normal-1', 'normal-2', 'normal-3']);
    });

    it('accumulates intra-frame yieldBeforeJob work across yieldFn and yields via frameYieldFn when budgetMs is hit (#6460)', async () => {
      let nowMs = 100;
      let intraYields = 0;
      let frameYields = 0;
      const frameResolvers: Array<() => void> = [];
      const order: string[] = [];

      const q = createBudgetedYieldQueue({
        budgetMs: 4,
        now: () => nowMs,
        yieldFn: () => {
          intraYields += 1;
          return Promise.resolve();
        },
        frameYieldFn: () => {
          frameYields += 1;
          return new Promise<void>((resolve) => {
            frameResolvers.push(resolve);
          });
        },
      });

      // Two 2.5 ms intra-frame jobs exceed the 4 ms budget cumulatively across yieldFn, forcing a real frame yield before job 3.
      q.enqueue(
        () => {
          nowMs += 2.5;
          order.push('job-1');
        },
        { yieldBeforeJob: true },
      );
      q.enqueue(
        () => {
          nowMs += 2.5;
          order.push('job-2');
        },
        { yieldBeforeJob: true },
      );
      q.enqueue(
        () => {
          nowMs += 1;
          order.push('job-3');
        },
        { yieldBeforeJob: true },
      );

      for (let i = 0; i < 6; i++) await Promise.resolve();
      expect(order).toEqual(['job-1', 'job-2']);
      expect(intraYields).toBe(2);
      expect(frameYields).toBe(1);
      expect(q.pendingCount()).toBe(1);

      frameResolvers.shift()?.();
      for (let i = 0; i < 6; i++) await Promise.resolve();
      expect(order).toEqual(['job-1', 'job-2', 'job-3']);
      expect(q.pendingCount()).toBe(0);
    });

    it('fast-paths yieldAnimationFrame when document.visibilityState is hidden (#6460)', async () => {
      const yieldMock = vi.fn(() => Promise.resolve());
      const rafMock = vi.fn(() => 99);
      vi.stubGlobal('scheduler', { yield: yieldMock });
      vi.stubGlobal('requestAnimationFrame', rafMock);
      vi.stubGlobal('document', { visibilityState: 'hidden' });

      await expect(yieldAnimationFrame()).resolves.toBeUndefined();
      expect(rafMock).not.toHaveBeenCalled();
      expect(yieldMock).toHaveBeenCalledTimes(1);
    });
  });

  describe('deadline-aware scheduleIdleTask (#6239)', () => {
    it('defers low-slack IdleDeadline callbacks and omits forced timeout unless specified', () => {
      const queued: Array<{ cb: IdleRequestCallback; opts: IdleRequestOptions | undefined }> = [];
      let nextId = 1;
      const canceled: number[] = [];
      const win = {
        requestIdleCallback(cb: IdleRequestCallback, opts?: IdleRequestOptions) {
          queued.push({ cb, opts });
          return nextId++;
        },
        cancelIdleCallback(id: number) {
          canceled.push(id);
        },
      };

      let ran = 0;
      const stop = scheduleIdleTask(
        win,
        () => {
          ran++;
        },
        { minRemainingMs: 12 },
      );

      expect(queued).toHaveLength(1);
      expect(queued[0]?.opts).toBeUndefined();

      // Low-slack callback (< 12 ms remaining, !didTimeout) defers without executing inline.
      queued.shift()?.cb({ didTimeout: false, timeRemaining: () => 2 } as IdleDeadline);
      expect(ran).toBe(0);
      expect(queued).toHaveLength(1);

      // Genuine idle slack (>= 12 ms) runs inline once.
      queued.shift()?.cb({ didTimeout: false, timeRemaining: () => 18 } as IdleDeadline);
      expect(ran).toBe(1);
      expect(queued).toHaveLength(0);

      // Cancelling prevents pending work from running even if the idle callback fires later.
      const stop2 = scheduleIdleTask(win, () => {
        ran++;
      });
      expect(queued).toHaveLength(1);
      stop2();
      expect(canceled).toEqual([3]);
      queued.shift()?.cb({ didTimeout: false, timeRemaining: () => 40 } as IdleDeadline);
      expect(ran).toBe(1);
      stop();
    });

    it('yields via scheduler.yield() on timed-out low-slack IdleDeadline instead of stalling IdleRequestCallback', async () => {
      const yieldMock = vi.fn(() => Promise.resolve());
      vi.stubGlobal('scheduler', { yield: yieldMock });
      const queued: IdleRequestCallback[] = [];
      const win = {
        requestIdleCallback(cb: IdleRequestCallback) {
          queued.push(cb);
          return queued.length;
        },
        cancelIdleCallback() {},
      };

      let ran = 0;
      scheduleIdleTask(
        win,
        () => {
          ran++;
        },
        { minRemainingMs: 12, timeoutMs: 2000 },
      );

      queued.shift()?.({ didTimeout: true, timeRemaining: () => 0 } as IdleDeadline);
      // Timed-out callback exits IdleRequestCallback immediately and hands off to yieldAnimationFrame().
      expect(ran).toBe(0);
      expect(yieldMock).toHaveBeenCalledTimes(1);
      for (let i = 0; i < 3; i++) await Promise.resolve();
      expect(ran).toBe(1);
    });

    it('routes timed-out IdleDeadline across requestAnimationFrame when visible (#6460)', async () => {
      let rafCb: FrameRequestCallback | undefined;
      vi.stubGlobal('document', { visibilityState: 'visible' });
      vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
        rafCb = cb;
        return 1;
      });
      const yieldMock = vi.fn(() => Promise.resolve());
      vi.stubGlobal('scheduler', { yield: yieldMock });

      const queued: IdleRequestCallback[] = [];
      const win = {
        requestIdleCallback(cb: IdleRequestCallback) {
          queued.push(cb);
          return queued.length;
        },
        cancelIdleCallback() {},
      };

      let ran = 0;
      scheduleIdleTask(
        win,
        () => {
          ran++;
        },
        { minRemainingMs: 12, timeoutMs: 2000 },
      );

      queued.shift()?.({ didTimeout: true, timeRemaining: () => 0 } as IdleDeadline);
      expect(ran).toBe(0);
      expect(rafCb).toBeTypeOf('function');
      expect(yieldMock).not.toHaveBeenCalled();

      rafCb?.(16);
      for (let i = 0; i < 4; i++) await Promise.resolve();
      expect(yieldMock).toHaveBeenCalledTimes(1);
      expect(ran).toBe(1);
    });

    it('keeps default-on lazy boot flags in web-world-screen-atlas chunk queued via mountLazyFlag (#6239)', () => {
      const flagSources = import.meta.glob<string>(
        [
          '../flags/building.ts',
          '../flags/digging.ts',
          '../flags/lore-decoder.ts',
          '../flags/models.ts',
          '../flags/transit.ts',
          '../flags/web-season-look.ts',
          '../flags/web-world-screen-atlas.ts',
          '../flags/world-markings.ts',
        ],
        { eager: true, query: '?raw', import: 'default' },
      );
      expect(Object.keys(flagSources)).toHaveLength(8);
      for (const [file, src] of Object.entries(flagSources)) {
        expect(src, `${file} must queue lazy attach via mountLazyFlag`).toContain('mountLazyFlag(');
        expect(src, `${file} must not bypass mountLazyFlag with raw import().then`).not.toMatch(
          /import\([^)]+\)\s*\.then\(/,
        );
      }
    });
  });
});
