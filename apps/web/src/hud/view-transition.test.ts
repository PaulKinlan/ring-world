import { describe, expect, it } from 'vitest';
import {
  cancelActiveHudViewTransition,
  evaluateHudViewTransition,
  type HudStartViewTransitionFn,
  type HudViewTransitionDocument,
  type HudViewTransitionLike,
  isHudViewTransitionActive,
  runHudViewTransition,
} from './view-transition.ts';

function makeMockDoc(opts?: {
  visibilityState?: DocumentVisibilityState;
  reducedMotion?: boolean;
  forcedColors?: boolean;
  bodyClasses?: string[];
  rootClasses?: string[];
  startViewTransition?: HudStartViewTransitionFn;
}): HudViewTransitionDocument {
  const win = {
    matchMedia: (q: string) => ({
      matches:
        (q.includes('prefers-reduced-motion') && Boolean(opts?.reducedMotion)) ||
        (q.includes('forced-colors') && Boolean(opts?.forcedColors)),
    }),
  } as unknown as Pick<Window, 'matchMedia'>;

  const rootSet = new Set(opts?.rootClasses ?? []);
  const bodySet = new Set(opts?.bodyClasses ?? []);

  return {
    visibilityState: opts?.visibilityState ?? 'visible',
    defaultView: win,
    documentElement: {
      classList: { contains: (c: string) => rootSet.has(c) } as unknown as DOMTokenList,
    },
    body: {
      classList: { contains: (c: string) => bodySet.has(c) } as unknown as DOMTokenList,
    },
    ...(opts?.startViewTransition ? { startViewTransition: opts.startViewTransition } : {}),
  };
}

describe('hud/view-transition (#4799 Slice 2)', () => {
  it('runs synchronously without startViewTransition when API is missing, hidden, reduced-motion, or forced-colors', async () => {
    let calls = 0;
    const unsupported = runHudViewTransition(
      () => {
        calls += 1;
      },
      { doc: makeMockDoc() },
    );
    expect(unsupported.usedTransition).toBe(false);
    expect(unsupported.skippedReason).toBe('unsupported');
    expect(calls).toBe(1);
    await unsupported.finished;

    let vtInvocations = 0;
    const startMock: HudStartViewTransitionFn = (arg) => {
      vtInvocations += 1;
      const update = typeof arg === 'function' ? arg : arg.update;
      void update();
      return { finished: Promise.resolve() };
    };

    const hiddenRes = runHudViewTransition(
      () => {
        calls += 1;
      },
      { doc: makeMockDoc({ visibilityState: 'hidden', startViewTransition: startMock }) },
    );
    expect(hiddenRes.usedTransition).toBe(false);
    expect(hiddenRes.skippedReason).toBe('hidden');

    const reducedRes = runHudViewTransition(
      () => {
        calls += 1;
      },
      { doc: makeMockDoc({ reducedMotion: true, startViewTransition: startMock }) },
    );
    expect(reducedRes.usedTransition).toBe(false);
    expect(reducedRes.skippedReason).toBe('reduced-motion');

    const classReduced = evaluateHudViewTransition({
      doc: makeMockDoc({ rootClasses: ['aw-reduced-motion'], startViewTransition: startMock }),
    });
    expect(classReduced).toEqual({ enabled: false, reason: 'reduced-motion' });

    const forcedRes = runHudViewTransition(
      () => {
        calls += 1;
      },
      { doc: makeMockDoc({ forcedColors: true, startViewTransition: startMock }) },
    );
    expect(forcedRes.usedTransition).toBe(false);
    expect(forcedRes.skippedReason).toBe('forced-colors');

    const disabledRes = runHudViewTransition(
      () => {
        calls += 1;
      },
      { doc: makeMockDoc({ startViewTransition: startMock }), disabled: true },
    );
    expect(disabledRes.usedTransition).toBe(false);
    expect(disabledRes.skippedReason).toBe('disabled');
    expect(vtInvocations).toBe(0);
    expect(calls).toBe(5);
  });

  it('guards against re-entrant and concurrent overlapping transitions while safely silences skipped rejections', async () => {
    let resolveFinished: () => void = () => undefined;
    let skipCalls = 0;
    const receivedTypes: string[][] = [];

    const doc = makeMockDoc({
      startViewTransition: (arg) => {
        const update = typeof arg === 'function' ? arg : arg.update;
        if (typeof arg !== 'function' && arg.types) {
          receivedTypes.push([...arg.types]);
        }
        void update();
        const finished = new Promise<void>((res) => {
          resolveFinished = res;
        });
        return {
          ready: Promise.reject(new Error('AbortError')),
          updateCallbackDone: Promise.resolve(),
          finished,
          skipTransition: () => {
            skipCalls += 1;
          },
        } satisfies HudViewTransitionLike;
      },
    });

    let nestedReason: string | undefined;
    let outerRan = 0;
    let nestedRan = 0;
    let overlapRan = 0;

    const first = runHudViewTransition(
      () => {
        outerRan += 1;
        const inner = runHudViewTransition(
          () => {
            nestedRan += 1;
          },
          { doc },
        );
        nestedReason = inner.skippedReason;
      },
      { doc, types: ['hud-panel', 'hud-panel', 'invalid type!'] },
    );

    expect(first.usedTransition).toBe(true);
    expect(receivedTypes).toEqual([['hud-panel']]);
    expect(outerRan).toBe(1);
    expect(nestedRan).toBe(1);
    expect(nestedReason).toBe('reentrant');
    expect(isHudViewTransitionActive(doc)).toBe(true);

    // Concurrent call with default `overlap: 'fallback'` runs synchronously without tearing.
    const second = runHudViewTransition(
      () => {
        overlapRan += 1;
      },
      { doc },
    );
    expect(second.usedTransition).toBe(false);
    expect(second.skippedReason).toBe('active');
    expect(overlapRan).toBe(1);

    resolveFinished();
    await first.finished;
    expect(isHudViewTransitionActive(doc)).toBe(false);

    // Next transition with `overlap: 'skip-previous'` cancels the prior transition cleanly.
    let rejectPrev: (err: unknown) => void = () => undefined;
    const docSkip = makeMockDoc({
      startViewTransition: (arg) => {
        const update = typeof arg === 'function' ? arg : arg.update;
        void update();
        return {
          finished: new Promise<void>((_, rej) => {
            rejectPrev = rej;
          }),
          skipTransition: () => {
            skipCalls += 1;
            rejectPrev(new Error('skipped'));
          },
        };
      },
    });

    const a = runHudViewTransition(() => undefined, { doc: docSkip });
    const b = runHudViewTransition(() => undefined, {
      doc: docSkip,
      overlap: 'skip-previous',
    });
    expect(a.usedTransition).toBe(true);
    expect(b.usedTransition).toBe(true);
    expect(skipCalls).toBe(1);
    cancelActiveHudViewTransition(docSkip);
    expect(skipCalls).toBe(2);
    expect(isHudViewTransitionActive(docSkip)).toBe(false);
    await Promise.all([a.finished, b.finished]);
  });

  it('never runs fn twice if startViewTransition falls back from typed options object to function callback', async () => {
    let ran = 0;
    let calls = 0;
    const doc = makeMockDoc({
      startViewTransition: (arg) => {
        calls += 1;
        if (typeof arg !== 'function') {
          throw new TypeError('legacy function-only signature');
        }
        arg();
        return { finished: Promise.resolve() };
      },
    });

    const res = runHudViewTransition(
      () => {
        ran += 1;
      },
      { doc, types: ['dock-open'] },
    );
    expect(res.usedTransition).toBe(true);
    expect(calls).toBe(2);
    expect(ran).toBe(1);
    await res.finished;
  });
});
