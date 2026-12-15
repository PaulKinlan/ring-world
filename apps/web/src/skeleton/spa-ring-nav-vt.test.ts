import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppRingUpdate } from '../app.ts';
import { addressPath } from '../base-path.ts';
import { buildRing } from '../world.ts';
import {
  evaluateSpaRingViewTransition,
  navigateRingUrl,
  SPA_RING_VIEW_TRANSITION_CSS,
  SPA_RING_VIEW_TRANSITION_DURATION_MS,
  SPA_RING_VIEW_TRANSITION_STYLE_ID,
  SPA_RING_VIEW_TRANSITION_TYPE,
  type SpaLocationLike,
  type SpaNavAppLike,
  type SpaStartViewTransitionFn,
  type SpaViewTransitionDocument,
  type SpaViewTransitionLike,
  type SpaWindowLike,
} from './spa-ring-nav.ts';

function deferred() {
  let resolve!: () => void;
  let reject!: (err?: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createFakeDoc(opts?: {
  visibilityState?: DocumentVisibilityState;
  htmlClasses?: string[];
  bodyClasses?: string[];
  cleanNode?: boolean;
  startViewTransition?: SpaStartViewTransitionFn | undefined;
  hasStart?: boolean;
}) {
  const htmlSet = new Set<string>(opts?.htmlClasses ?? []);
  const bodySet = new Set<string>(opts?.bodyClasses ?? []);
  const attrs = new Map<string, string>();
  const styles = new Map<string, { id: string; textContent: string }>();

  const defaultStart: SpaStartViewTransitionFn = (arg) => {
    const fn = typeof arg === 'function' ? arg : arg.update;
    fn();
    return {
      ready: Promise.resolve(),
      updateCallbackDone: Promise.resolve(),
      finished: Promise.resolve(),
      skipTransition: vi.fn(),
    };
  };

  const doc: SpaViewTransitionDocument = {
    visibilityState: opts?.visibilityState ?? 'visible',
    documentElement: {
      classList: {
        contains: (name: string) => htmlSet.has(name),
      } as DOMTokenList,
      setAttribute: (k: string, v: string) => {
        attrs.set(k, v);
      },
      removeAttribute: (k: string) => {
        attrs.delete(k);
      },
    },
    body: {
      classList: {
        contains: (name: string) => bodySet.has(name),
      } as DOMTokenList,
    },
    head: {
      appendChild: (el: { id: string; textContent: string }) => {
        styles.set(el.id, el);
        return el;
      },
    } as unknown as HTMLHeadElement,
    createElement: (() => ({ id: '', textContent: '' })) as unknown as Document['createElement'],
    getElementById: ((id: string) =>
      styles.get(id) ?? null) as unknown as Document['getElementById'],
    querySelector: ((sel: string) =>
      opts?.cleanNode && sel.includes('.aw-clean')
        ? ({} as Element)
        : null) as unknown as Document['querySelector'],
    ...(opts?.hasStart === false
      ? {}
      : { startViewTransition: opts?.startViewTransition ?? defaultStart }),
  };

  return { doc, attrs, styles, htmlSet, bodySet };
}

function createSpaHarness(
  initialPath = '/r/amber-hollow?t=0.42',
  mediaMatches: Record<string, boolean> = {},
  doc?: SpaViewTransitionDocument | null,
) {
  const origin = 'https://arcward.app';
  let href = `${origin}${initialPath}`;
  const pushed: string[] = [];
  const updates: AppRingUpdate[] = [];
  const assign = vi.fn();

  const location: SpaLocationLike = {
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
    assign,
    reload: vi.fn(),
  };

  const win: SpaWindowLike = {
    location,
    ...(doc !== undefined ? { document: doc } : {}),
    history: {
      state: null,
      pushState(_s: unknown, _t: string, url?: string | URL | null) {
        const next = String(url ?? '/');
        pushed.push(next);
        href = new URL(next, origin).href;
      },
    },
    matchMedia: ((query: string) => ({
      matches: Boolean(mediaMatches[query]),
      media: query,
    })) as unknown as Window['matchMedia'],
  };

  const initialSpec = buildRing('amber-hollow', {}).spec;
  const app: SpaNavAppLike = {
    address: { ring: 'amber-hollow', overrides: {}, flags: [] },
    flags: [],
    spec: initialSpec,
    hub: null as unknown as SpaNavAppLike['hub'],
    updateRing(next: AppRingUpdate) {
      updates.push(next);
      (app as { spec: typeof next.spec }).spec = next.spec;
      (app as { address: typeof next.address }).address = next.address;
      void addressPath(next.address);
    },
    readCurrentView: () => null,
  };

  return { app, win, pushed, updates, assign };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('spa-ring-nav progressive View Transitions (#6625)', () => {
  it('defines subtle <= 220ms zero-CLS CSS with separate type/attr rule blocks and reduced-motion/forced-colors override', () => {
    expect(SPA_RING_VIEW_TRANSITION_TYPE).toBe('ring-swap');
    expect(SPA_RING_VIEW_TRANSITION_DURATION_MS).toBeLessThanOrEqual(220);
    expect(SPA_RING_VIEW_TRANSITION_CSS).toContain(
      `animation-duration:${SPA_RING_VIEW_TRANSITION_DURATION_MS}ms`,
    );
    expect(SPA_RING_VIEW_TRANSITION_CSS).toContain('pointer-events:none');
    expect(SPA_RING_VIEW_TRANSITION_CSS).toContain('html[data-aw-vt="ring-swap"]');
    expect(SPA_RING_VIEW_TRANSITION_CSS).toContain(':active-view-transition-type(ring-swap)');
    // Separate blocks: never combine the newer pseudo-class and attribute fallback in one selector list.
    expect(SPA_RING_VIEW_TRANSITION_CSS).not.toContain(
      'html[data-aw-vt="ring-swap"]::view-transition-group(root),:active-view-transition-type',
    );
    expect(SPA_RING_VIEW_TRANSITION_CSS).toContain('prefers-reduced-motion:reduce');
    expect(SPA_RING_VIEW_TRANSITION_CSS).toContain('forced-colors:active');
    expect(SPA_RING_VIEW_TRANSITION_CSS).not.toMatch(/!important/i);
    expect(SPA_RING_VIEW_TRANSITION_CSS).not.toMatch(/z-index\s*:/i);
  });

  it('uses startViewTransition({ update, types: ["ring-swap"] }), lazily injects style once, and cleans up data-aw-vt on finish', async () => {
    const fin = deferred();
    const calls: unknown[] = [];
    const fake = createFakeDoc({
      startViewTransition: (arg) => {
        calls.push(arg);
        const fn = typeof arg === 'function' ? arg : arg.update;
        fn();
        return {
          ready: Promise.resolve(),
          updateCallbackDone: Promise.resolve(),
          finished: fin.promise,
          skipTransition: vi.fn(),
        };
      },
    });
    const h = createSpaHarness('/r/amber-hollow', {}, fake.doc);

    expect(navigateRingUrl('/r/velvet-ridge?terrainVersion=2', { app: h.app, win: h.win })).toBe(
      'spa',
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ types: ['ring-swap'] });
    expect(h.updates).toHaveLength(1);
    expect(h.updates[0]?.address.ring).toBe('velvet-ridge');
    expect(fake.styles.size).toBe(1);
    expect(fake.styles.get(SPA_RING_VIEW_TRANSITION_STYLE_ID)?.textContent).toBe(
      SPA_RING_VIEW_TRANSITION_CSS,
    );
    expect(fake.attrs.get('data-aw-vt')).toBe('ring-swap');

    fin.resolve();
    await fin.promise;
    await Promise.resolve();
    await Promise.resolve();
    expect(fake.attrs.has('data-aw-vt')).toBe(false);
  });

  it('strictly gates off unsupported, disabled, hidden, reduced-motion, forced-colors, Clean View, and re-entrant swaps', () => {
    // Unsupported
    expect(evaluateSpaRingViewTransition({ doc: createFakeDoc({ hasStart: false }).doc })).toEqual({
      enabled: false,
      reason: 'unsupported',
    });
    // Disabled
    expect(evaluateSpaRingViewTransition({ doc: createFakeDoc().doc, disabled: true })).toEqual({
      enabled: false,
      reason: 'disabled',
    });
    // Hidden / prerender
    expect(
      evaluateSpaRingViewTransition({ doc: createFakeDoc({ visibilityState: 'hidden' }).doc }),
    ).toEqual({ enabled: false, reason: 'hidden' });
    // Reduced motion via matchMedia, html class, body class
    expect(
      evaluateSpaRingViewTransition({
        doc: createFakeDoc().doc,
        win: createSpaHarness('/r/a', { '(prefers-reduced-motion: reduce)': true }).win,
      }),
    ).toEqual({ enabled: false, reason: 'reduced-motion' });
    expect(
      evaluateSpaRingViewTransition({
        doc: createFakeDoc({ htmlClasses: ['aw-reduced-motion'] }).doc,
      }),
    ).toEqual({ enabled: false, reason: 'reduced-motion' });
    expect(
      evaluateSpaRingViewTransition({
        doc: createFakeDoc({ bodyClasses: ['aw-reduced-motion'] }).doc,
      }),
    ).toEqual({ enabled: false, reason: 'reduced-motion' });
    // Forced colors
    expect(
      evaluateSpaRingViewTransition({
        doc: createFakeDoc().doc,
        win: createSpaHarness('/r/a', { '(forced-colors: active)': true }).win,
      }),
    ).toEqual({ enabled: false, reason: 'forced-colors' });
    // Clean View via html, body, descendant node, entering/exiting ?clean=1, or ?benchShot=1
    expect(
      evaluateSpaRingViewTransition({ doc: createFakeDoc({ htmlClasses: ['aw-clean'] }).doc }),
    ).toEqual({ enabled: false, reason: 'clean-view' });
    expect(
      evaluateSpaRingViewTransition({ doc: createFakeDoc({ bodyClasses: ['aw-clean'] }).doc }),
    ).toEqual({ enabled: false, reason: 'clean-view' });
    expect(evaluateSpaRingViewTransition({ doc: createFakeDoc({ cleanNode: true }).doc })).toEqual({
      enabled: false,
      reason: 'clean-view',
    });
    expect(
      evaluateSpaRingViewTransition({
        doc: createFakeDoc().doc,
        curLoc: new URL('https://arcward.app/r/a'),
        dest: new URL('https://arcward.app/r/b?clean=1'),
      }),
    ).toEqual({ enabled: false, reason: 'clean-view' });
    expect(
      evaluateSpaRingViewTransition({
        doc: createFakeDoc().doc,
        curLoc: new URL('https://arcward.app/r/a?clean=true'),
        dest: new URL('https://arcward.app/r/b'),
      }),
    ).toEqual({ enabled: false, reason: 'clean-view' });
    expect(
      evaluateSpaRingViewTransition({
        doc: createFakeDoc().doc,
        dest: new URL('https://arcward.app/r/b?benchShot=1'),
      }),
    ).toEqual({ enabled: false, reason: 'clean-view' });

    // End-to-end bypass check: startViewTransition is NOT invoked, updateRing runs synchronously once.
    const spyStart = vi.fn();
    const fakeClean = createFakeDoc({
      htmlClasses: ['aw-clean'],
      startViewTransition: spyStart as unknown as SpaStartViewTransitionFn,
    });
    const h = createSpaHarness('/r/amber-hollow', {}, fakeClean.doc);
    expect(navigateRingUrl('/r/dawn-arc', { app: h.app, win: h.win })).toBe('spa');
    expect(spyStart).not.toHaveBeenCalled();
    expect(h.updates).toHaveLength(1);
    expect(h.updates[0]?.address.ring).toBe('dawn-arc');
    expect(fakeClean.styles.size).toBe(0);

    // Re-entrant call inside updateRing bypasses nested startViewTransition cleanly.
    let startCount = 0;
    const fakeReentrant = createFakeDoc({
      startViewTransition: (arg) => {
        startCount += 1;
        const fn = typeof arg === 'function' ? arg : arg.update;
        fn();
        return { finished: Promise.resolve(), skipTransition: vi.fn() };
      },
    });
    const hr = createSpaHarness('/r/amber-hollow', {}, fakeReentrant.doc);
    const origUpdate = hr.app.updateRing;
    let nestedTriggered = false;
    (hr.app as { updateRing: typeof origUpdate }).updateRing = (next) => {
      origUpdate?.(next);
      if (!nestedTriggered) {
        nestedTriggered = true;
        navigateRingUrl('/r/solace-crest', { app: hr.app, win: hr.win });
      }
    };
    navigateRingUrl('/r/dawn-arc', { app: hr.app, win: hr.win });
    expect(startCount).toBe(1);
    expect(hr.updates.map((u) => u.address.ring)).toEqual(['dawn-arc', 'solace-crest']);
  });

  it('guarantees zero double-navigation across legacy overload fallback, post-update throws, and null returns', () => {
    // 1. Chrome 111-124 fallback: `{ update, types }` throws before running update -> falls back to callback overload.
    const legacyCalls: string[] = [];
    const legacyDoc = createFakeDoc({
      startViewTransition: (arg) => {
        if (typeof arg === 'object') {
          legacyCalls.push('options-throw');
          throw new TypeError('options not supported');
        }
        legacyCalls.push('callback');
        arg();
        return { finished: Promise.resolve(), skipTransition: vi.fn() };
      },
    });
    const h1 = createSpaHarness('/r/amber-hollow', {}, legacyDoc.doc);
    expect(navigateRingUrl('/r/dawn-arc', { app: h1.app, win: h1.win })).toBe('spa');
    expect(legacyCalls).toEqual(['options-throw', 'callback']);
    expect(h1.updates).toHaveLength(1);

    // 2. Options overload invokes update AND THEN throws -> MUST NOT re-invoke via callback or sync fallback!
    const postThrowDoc = createFakeDoc({
      startViewTransition: (arg) => {
        const fn = typeof arg === 'function' ? arg : arg.update;
        fn();
        throw new Error('post-update boom');
      },
    });
    const h2 = createSpaHarness('/r/amber-hollow', {}, postThrowDoc.doc);
    expect(navigateRingUrl('/r/dawn-arc', { app: h2.app, win: h2.win })).toBe('spa');
    expect(h2.updates).toHaveLength(1);
    expect(postThrowDoc.attrs.has('data-aw-vt')).toBe(false);

    // 3. Both overloads throw before running update -> sync fallback runs updateRing exactly once.
    const bothThrowDoc = createFakeDoc({
      startViewTransition: () => {
        throw new Error('unsupported environment');
      },
    });
    const h3 = createSpaHarness('/r/amber-hollow', {}, bothThrowDoc.doc);
    expect(navigateRingUrl('/r/dawn-arc', { app: h3.app, win: h3.win })).toBe('spa');
    expect(h3.updates).toHaveLength(1);
    expect(bothThrowDoc.attrs.has('data-aw-vt')).toBe(false);

    // 4. Null return before running update -> sync fallback runs updateRing exactly once.
    const nullDoc = createFakeDoc({
      startViewTransition: () => null as unknown as SpaViewTransitionLike,
    });
    const h4 = createSpaHarness('/r/amber-hollow', {}, nullDoc.doc);
    expect(navigateRingUrl('/r/dawn-arc', { app: h4.app, win: h4.win })).toBe('spa');
    expect(h4.updates).toHaveLength(1);
    expect(nullDoc.attrs.has('data-aw-vt')).toBe(false);
  });

  it('cancels overlapping transitions, drops stale async callbacks, and preserves newer data-aw-vt cleanup', async () => {
    const callbacks: Array<() => void> = [];
    const finishes: Array<ReturnType<typeof deferred>> = [];
    const skips: Array<ReturnType<typeof vi.fn>> = [];

    const asyncDoc = createFakeDoc({
      startViewTransition: (arg) => {
        const fn = typeof arg === 'function' ? arg : arg.update;
        callbacks.push(fn);
        const fin = deferred();
        finishes.push(fin);
        const skip = vi.fn();
        skips.push(skip);
        return {
          ready: fin.promise,
          updateCallbackDone: Promise.resolve(),
          finished: fin.promise,
          skipTransition: skip,
        };
      },
    });
    const h = createSpaHarness('/r/amber-hollow', {}, asyncDoc.doc);

    // Hop 1 queued asynchronously.
    expect(navigateRingUrl('/r/dawn-arc', { app: h.app, win: h.win })).toBe('spa');
    expect(h.updates).toHaveLength(0);
    expect(asyncDoc.attrs.get('data-aw-vt')).toBe('ring-swap');

    // Hop 2 arrives before Hop 1's update callback runs -> skips Hop 1.
    expect(navigateRingUrl('/r/velvet-ridge', { app: h.app, win: h.win })).toBe('spa');
    expect(skips[0]).toHaveBeenCalledTimes(1);
    expect(asyncDoc.attrs.get('data-aw-vt')).toBe('ring-swap');

    // Hop 1's stale callback fires after Hop 2 started -> MUST NOT overwrite Hop 2!
    callbacks[0]?.();
    expect(h.updates).toHaveLength(0);

    // Hop 1's skipped transition rejects with AbortError -> silenced & must NOT strip Hop 2's attr!
    finishes[0]?.reject(new Error('AbortError'));
    await Promise.resolve();
    await Promise.resolve();
    expect(asyncDoc.attrs.get('data-aw-vt')).toBe('ring-swap');

    // Hop 2's callback runs -> applies velvet-ridge once.
    callbacks[1]?.();
    expect(h.updates).toHaveLength(1);
    expect(h.updates[0]?.address.ring).toBe('velvet-ridge');

    // Hop 2 finishes -> clears data-aw-vt cleanly.
    finishes[1]?.resolve();
    await finishes[1]?.promise;
    await Promise.resolve();
    await Promise.resolve();
    expect(asyncDoc.attrs.has('data-aw-vt')).toBe(false);
  });

  it('skips animating if updateRing transitions into Clean View mid-swap', () => {
    const skip = vi.fn();
    const fake = createFakeDoc({
      startViewTransition: (arg) => {
        const fn = typeof arg === 'function' ? arg : arg.update;
        fn();
        return { finished: Promise.resolve(), skipTransition: skip };
      },
    });
    const h = createSpaHarness('/r/amber-hollow', {}, fake.doc);
    const origUpdate = h.app.updateRing;
    (h.app as { updateRing: typeof origUpdate }).updateRing = (next) => {
      fake.htmlSet.add('aw-clean');
      origUpdate?.(next);
    };
    navigateRingUrl('/r/dawn-arc', { app: h.app, win: h.win });
    expect(h.updates).toHaveLength(1);
    expect(skip).toHaveBeenCalledTimes(1);
    expect(fake.attrs.has('data-aw-vt')).toBe(false);
  });
});
