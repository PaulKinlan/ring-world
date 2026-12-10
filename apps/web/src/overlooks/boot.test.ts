import type { MainToSim, RingPos, RingSpec } from '@arcward/core';
import { cylinderPresets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import type { StartView } from '../integration/start-view-search.ts';
import {
  type AttachNextOverlookOptions,
  attachNextOverlook,
  isOverlookPosInOptionBWindow,
  OVERLOOK_HUD_CSS,
  pickNextOverlookIndex,
  resolveOverlookOptionBPairs,
  shouldIgnoreOverlookHotkey,
  snapOverlookPosToLandStrip,
  wrapOverlookAbsS,
} from './boot.ts';

function vista(s: number, over: Partial<StartView> = {}): StartView {
  return {
    pos: { ts0: 0, s, u: 0, h: 10 },
    look: [0, 0],
    horizonRad: 0.2,
    ...over,
  };
}

describe('pickNextOverlookIndex', () => {
  it('guards NaN and Infinity currentIndex values cleanly', () => {
    const vistas = [vista(0), vista(200), vista(400)];
    expect(pickNextOverlookIndex(vistas, null, Number.NaN, 10_000)).toBe(0);
    expect(pickNextOverlookIndex(vistas, null, Number.POSITIVE_INFINITY, 10_000)).toBe(0);
    expect(pickNextOverlookIndex(vistas, null, 0, 10_000)).toBe(1);
    expect(pickNextOverlookIndex(vistas, null, 2, 10_000)).toBe(0);
  });

  it('guards degenerate circumferenceM, non-finite poses/minHopM, and overflow-safe distances', () => {
    const vistas = [
      vista(0),
      vista(10, { pos: { ts0: Number.NaN, s: 10, u: 0, h: 10 } }),
      vista(500),
    ];
    expect(pickNextOverlookIndex(vistas, { ts0: 0, s: 0, u: 0, h: 10 }, 0, 0)).toBe(1);
    expect(pickNextOverlookIndex(vistas, { ts0: 0, s: 0, u: 0, h: 10 }, 0, Number.NaN)).toBe(1);
    expect(pickNextOverlookIndex(vistas, { ts0: Number.NaN, s: 0, u: 0, h: 10 }, 0, 10_000)).toBe(
      1,
    );
    // Skips invalid vista at idx 1 and selects distant valid vista at idx 2.
    expect(pickNextOverlookIndex(vistas, { ts0: 0, s: 0, u: 0, h: 10 }, 0, 10_000, 50)).toBe(2);
    // Overflow-safe Math.hypot handles extreme finite u without ds*ds+du*du Infinity false matches.
    const farVistas = [
      vista(0, { pos: { ts0: 0, s: 0, u: 0, h: 10 } }),
      vista(0, { pos: { ts0: 0, s: 0, u: 1e200, h: 10 } }),
    ];
    expect(pickNextOverlookIndex(farVistas, { ts0: 0, s: 0, u: 0, h: 10 }, -1, 10_000, 1e199)).toBe(
      1,
    );
  });
});

describe('shouldIgnoreOverlookHotkey (#1974)', () => {
  const baseEv = (over: Partial<KeyboardEvent> = {}) => ({
    key: 'g',
    defaultPrevented: false,
    repeat: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    target: null,
    ...over,
  });

  const fakeDoc = (
    opts: {
      activeElement?: unknown;
      dialogOpen?: boolean;
      cleanUi?: boolean;
      hiddenUi?: boolean;
      rootClean?: boolean;
    } = {},
  ) => ({
    activeElement: (opts.activeElement ?? null) as Element | null,
    documentElement: {
      classList: { contains: (c: string) => Boolean(opts.rootClean && c === 'aw-clean') },
    },
    querySelector(sel: string) {
      if (sel === 'dialog[open]') return opts.dialogOpen ? ({} as Element) : null;
      if (sel === '.aw-ui.aw-clean') return opts.cleanUi ? ({} as Element) : null;
      if (sel === '.aw-ui[hidden]') return opts.hiddenUi ? ({} as Element) : null;
      return null;
    },
  });

  it('guards defaultPrevented, activeElement, Clean View, dialogs, and modifiers', () => {
    expect(shouldIgnoreOverlookHotkey(baseEv(), fakeDoc())).toBe(false);
    expect(shouldIgnoreOverlookHotkey(baseEv({ key: 'G' }), fakeDoc())).toBe(false);
    expect(shouldIgnoreOverlookHotkey(baseEv({ key: 'n' }), fakeDoc())).toBe(false);
    expect(shouldIgnoreOverlookHotkey(baseEv({ key: 'N' }), fakeDoc())).toBe(false);
    expect(shouldIgnoreOverlookHotkey(baseEv({ key: 'n', shiftKey: true }), fakeDoc())).toBe(true);
    expect(shouldIgnoreOverlookHotkey(baseEv({ key: 'x' }), fakeDoc())).toBe(true);
    expect(shouldIgnoreOverlookHotkey(baseEv({ defaultPrevented: true }), fakeDoc())).toBe(true);
    expect(shouldIgnoreOverlookHotkey(baseEv({ repeat: true }), fakeDoc())).toBe(true);
    expect(shouldIgnoreOverlookHotkey(baseEv({ ctrlKey: true }), fakeDoc())).toBe(true);
    expect(
      shouldIgnoreOverlookHotkey(
        baseEv({ target: { tagName: 'BODY' } as unknown as EventTarget }),
        fakeDoc({ activeElement: { tagName: 'INPUT', type: 'text' } }),
      ),
    ).toBe(true);
    expect(shouldIgnoreOverlookHotkey(baseEv(), fakeDoc({ dialogOpen: true }))).toBe(true);
    expect(shouldIgnoreOverlookHotkey(baseEv(), fakeDoc({ cleanUi: true }))).toBe(true);
    expect(shouldIgnoreOverlookHotkey(baseEv(), fakeDoc({ hiddenUi: true }))).toBe(false);
    expect(shouldIgnoreOverlookHotkey(baseEv(), fakeDoc({ rootClean: true }))).toBe(true);
  });

  it('guards IME composition, Shadow DOM composedPath inputs, contenteditable, and [aria-modal="true"]', () => {
    expect(shouldIgnoreOverlookHotkey({ ...baseEv(), isComposing: true }, fakeDoc())).toBe(true);
    expect(
      shouldIgnoreOverlookHotkey(
        {
          ...baseEv(),
          target: { tagName: 'CUSTOM-SEARCH' } as unknown as EventTarget,
          composedPath: () => [{ tagName: 'INPUT', type: 'search' } as unknown as EventTarget],
        },
        fakeDoc(),
      ),
    ).toBe(true);
    expect(
      shouldIgnoreOverlookHotkey(
        baseEv({
          target: {
            tagName: 'DIV',
            getAttribute: (n: string) => (n === 'contenteditable' ? 'true' : null),
          } as unknown as EventTarget,
        }),
        fakeDoc(),
      ),
    ).toBe(true);
    const modalDoc = {
      activeElement: null,
      documentElement: { classList: { contains: () => false } },
      querySelector: (sel: string) =>
        sel === '[aria-modal="true"]:not([hidden])' ? ({} as Element) : null,
    };
    expect(shouldIgnoreOverlookHotkey(baseEv(), modalDoc)).toBe(true);

    // v2: IME keyCode 229 & body.aw-clean guard + throwing querySelector isolation
    expect(shouldIgnoreOverlookHotkey({ ...baseEv(), keyCode: 229 }, fakeDoc())).toBe(true);
    expect(
      shouldIgnoreOverlookHotkey(baseEv(), {
        activeElement: null,
        documentElement: { classList: { contains: () => false } },
        body: { classList: { contains: (c: string) => c === 'aw-clean' } },
        querySelector: () => null,
      }),
    ).toBe(true);
    expect(
      shouldIgnoreOverlookHotkey(baseEv(), {
        activeElement: null,
        documentElement: { classList: { contains: () => false } },
        querySelector: () => {
          throw new Error('stub');
        },
      }),
    ).toBe(false);
  });

  it("v2: enforces O'Neill Option B 3L+3W Land-Strip snap (even 6, odd 3, defaulted/NaN) while honoring Option A & open rings + CSS contracts", () => {
    const bandedBase = ringSpecFromName(
      'island-three-banded',
      cylinderPresets.islandThreeBanded,
    ).spec;
    const omittedB: RingSpec = {
      ...bandedBase,
      bands: undefined,
      generator: 'oneill-banded-v1',
    };
    const nanB: RingSpec = {
      ...bandedBase,
      bands: Number.NaN,
      generator: ' ONEILL-BANDED-V1 ',
    };
    const explicitA: RingSpec = {
      ...bandedBase,
      bands: 1,
      generator: 'oneill-banded-v1',
    };
    const openBanded: RingSpec = {
      ...ringSpecFromName('amber-hollow', { ringClass: 'small' }).spec,
      bands: undefined,
      generator: 'oneill-banded-v1',
    };

    expect(resolveOverlookOptionBPairs(bandedBase)).toBe(3);
    expect(resolveOverlookOptionBPairs({ ...bandedBase, bands: 3 })).toBe(3);
    expect(resolveOverlookOptionBPairs(omittedB)).toBe(3);
    expect(resolveOverlookOptionBPairs(nanB)).toBe(3);
    expect(resolveOverlookOptionBPairs(explicitA)).toBe(0);
    expect(resolveOverlookOptionBPairs(openBanded)).toBe(0);

    // Target inside Option B Window Strip 1/3 (0.25 * C) snaps safely onto solid Land Strip 1/3
    const windowS = omittedB.circumferenceM * 0.25;
    const glassPos: RingPos = {
      ts0: Math.floor(windowS / 64),
      s: windowS % 64,
      u: 999_999,
      h: omittedB.radiusM * 0.95,
    };
    expect(isOverlookPosInOptionBWindow(omittedB, glassPos)).toBe(true);
    const snapped = snapOverlookPosToLandStrip(omittedB, glassPos);
    expect(isOverlookPosInOptionBWindow(omittedB, snapped)).toBe(false);
    expect(Math.abs(snapped.u)).toBeLessThanOrEqual(omittedB.widthM * 0.5);
    expect(snapped.h).toBeLessThanOrEqual(omittedB.radiusM * 0.85);

    // Explicit Option A preserves circumferential coordinate untouched
    expect(isOverlookPosInOptionBWindow(explicitA, glassPos)).toBe(false);

    // CSS contracts: 4-selector Clean View, caption/toast yields, mobile clamp, reduced-motion, forced-colors, zero !important
    expect(OVERLOOK_HUD_CSS).not.toContain('!important');
    expect(OVERLOOK_HUD_CSS).toContain('body.aw-clean button.aw-overlook-btn');
    expect(OVERLOOK_HUD_CSS).toContain('.aw-p-audio-captions:not([hidden]):not(:empty)');
    expect(OVERLOOK_HUD_CSS).toContain('.aw-toast.aw-show');
    expect(OVERLOOK_HUD_CSS).toContain('@media (max-width: 600px)');
    expect(OVERLOOK_HUD_CSS).toContain('@media (prefers-reduced-motion: reduce)');
    expect(OVERLOOK_HUD_CSS).toContain('@media (forced-colors: active)');
  });
});

describe('attachNextOverlook lifecycle & race guards (#1974)', () => {
  const origDoc = globalThis.document;
  const origWin = globalThis.window;

  afterEach(() => {
    if (origDoc === undefined) delete (globalThis as { document?: unknown }).document;
    else globalThis.document = origDoc;
    if (origWin === undefined) delete (globalThis as { window?: unknown }).window;
    else globalThis.window = origWin;
  });

  function installMinimalDom() {
    const winTarget = new EventTarget();
    const attrs = new Map<string, string>();
    const btnListeners = new Map<string, Array<() => void>>();
    const removed = { count: 0 };
    const btn = {
      type: '',
      dataset: {} as Record<string, string>,
      textContent: '',
      disabled: false,
      style: { cssText: '' },
      parentElement: null as unknown,
      setAttribute: (k: string, v: string) => attrs.set(k, v),
      addEventListener: (type: string, fn: () => void) => {
        const list = btnListeners.get(type) ?? [];
        list.push(fn);
        btnListeners.set(type, list);
      },
      click: () => {
        for (const fn of btnListeners.get('click') ?? []) fn();
      },
      remove: () => {
        removed.count++;
      },
    };
    const fakeDoc = {
      activeElement: null,
      documentElement: { classList: { contains: () => false } },
      body: { append: () => {} },
      querySelector: () => null,
      createElement: () => btn,
    };
    globalThis.document = fakeDoc as unknown as Document;
    globalThis.window = winTarget as unknown as Window & typeof globalThis;
    return { winTarget, btn, removed };
  }

  it('prevents aborted Ring A finally from clobbering Ring B active abortController and isolates throwing detach()', async () => {
    const { winTarget, btn, removed } = installMinimalDom();
    const specA = ringSpecFromName('amber-hollow', { ringClass: 'small' }).spec;
    const specB = ringSpecFromName('solace-band', { ringClass: 'small' }).spec;
    let activeSpec: RingSpec = specA;
    const ringRef: { cb: ((next: { spec: RingSpec }) => void) | null } = { cb: null };
    const sent: MainToSim[] = [];
    const signals: AbortSignal[] = [];
    const resolvers: Array<(v: StartView[]) => void> = [];

    const app = {
      get spec() {
        return activeSpec;
      },
      started: Promise.resolve(true),
      sim: {
        send: (msg: MainToSim) => sent.push(msg),
        on: () => () => {},
      },
      readLiveView: () => ({
        tick: 1,
        pos: { ts0: Number.NaN, s: 0, u: 0, h: 0 } as RingPos,
        look: [0, 0] as const,
      }),
      onRingChange: (fn: (next: { spec: RingSpec }) => void) => {
        ringRef.cb = fn;
        return () => {
          throw new Error('offRing failure');
        };
      },
    } as unknown as App;

    const collect = vi.fn(
      (_spec: RingSpec, _from: RingPos, _opts: unknown, signal: AbortSignal) => {
        signals.push(signal);
        return new Promise<StartView[]>((resolve) => {
          resolvers.push(resolve);
        });
      },
    );

    const detach = attachNextOverlook(app, { collect, minHopM: Number.NaN });
    await app.started;
    await Promise.resolve();

    // 1. Start Ring A search.
    btn.click();
    expect(collect).toHaveBeenCalledTimes(1);
    expect(btn.disabled).toBe(true);

    // 2. Switch to Ring B before Ring A settles -> aborts signalA.
    activeSpec = specB;
    ringRef.cb?.({ spec: specB });
    expect(signals[0]?.aborted).toBe(true);
    expect(btn.disabled).toBe(false);

    // 3. Start Ring B search.
    btn.click();
    expect(collect).toHaveBeenCalledTimes(2);
    expect(btn.disabled).toBe(true);
    expect(signals[1]?.aborted).toBe(false);

    // 4. Ring A's aborted promise now settles -> MUST NOT clear Ring B's busy/abortController or label!
    resolvers[0]?.([]);
    await Promise.resolve();
    await Promise.resolve();
    expect(btn.disabled).toBe(true);
    expect(btn.textContent).toBe('Searching vistas…');

    // A keydown 'g' while Ring B is still searching must NOT start a duplicate Ring B search.
    winTarget.dispatchEvent(Object.assign(new Event('keydown'), { key: 'g' }));
    expect(collect).toHaveBeenCalledTimes(2);

    // 5. Detach with throwing offRing() must still abort Ring B's signal and remove the button.
    expect(() => detach()).not.toThrow();
    expect(signals[1]?.aborted).toBe(true);
    expect(removed.count).toBe(1);

    // Resolving Ring B after detach must not send teleport.
    resolvers[1]?.([
      vista(200, { look: [Number.NaN, Number.POSITIVE_INFINITY], horizonRad: Number.NaN }),
    ]);
    await Promise.resolve();
    expect(sent).toHaveLength(0);
  });

  it('sanitizes non-finite look/horizonRad and filters non-finite vistas before teleporting', async () => {
    installMinimalDom();
    const spec = ringSpecFromName('amber-hollow', { ringClass: 'small' }).spec;
    const sent: MainToSim[] = [];

    const app = {
      spec,
      started: Promise.resolve(true),
      sim: {
        send: (msg: MainToSim) => sent.push(msg),
        on: () => () => {},
      },
      readLiveView: () => ({
        tick: 1,
        pos: { ts0: 0, s: 0, u: 0, h: 10 },
        look: [0, 0] as const,
      }),
    } as unknown as App;

    const detach = attachNextOverlook(app, {
      collect: async () => [
        vista(10, { pos: { ts0: Number.NaN, s: 10, u: 0, h: 10 } }),
        vista(300, { look: [Number.NaN, Number.NEGATIVE_INFINITY], horizonRad: Number.NaN }),
      ],
    });
    await app.started;
    await Promise.resolve();

    const btn = (
      globalThis.document as unknown as { createElement: () => { click: () => void } }
    ).createElement();
    btn.click();
    await Promise.resolve();
    await Promise.resolve();

    const tp = sent.find((m) => m.type === 'teleport');
    expect(tp).toBeDefined();
    if (tp && tp.type === 'teleport') {
      expect(tp.pos.s).toBe(300);
      expect(tp.look).toEqual([0, 0]);
    }
    detach();

    // Clicking or pressing key after detach must be a complete no-op.
    const countAfterDetach = sent.length;
    btn.click();
    expect(sent).toHaveLength(countAfterDetach);
  });

  it('ignores hops cleanly when app.spec has degenerate dimensions', async () => {
    const { winTarget } = installMinimalDom();
    const spec = ringSpecFromName('amber-hollow', { ringClass: 'small' }).spec;
    const collect = vi.fn(async () => [vista(200)]);
    const app = {
      spec: { ...spec, radiusM: 0, widthM: -1 },
      started: Promise.resolve(true),
      sim: { send: vi.fn(), on: () => () => {} },
      readLiveView: () => null,
    } as unknown as App;

    const detach = attachNextOverlook(app, { collect });
    await app.started;
    await Promise.resolve();
    winTarget.dispatchEvent(Object.assign(new Event('keydown'), { key: 'g' }));
    await Promise.resolve();
    expect(collect).not.toHaveBeenCalled();
    detach();
  });

  it('guards 100dvw CSS, extreme ts0 wrap overflow, array/nullish specs & opts, and deep composedPath editable targets', () => {
    expect(OVERLOOK_HUD_CSS).toContain('calc(100dvw - 24px)');
    expect(OVERLOOK_HUD_CSS).not.toContain('100vw');

    // Exact modular wrap stays finite at ts0 = 1e305 even with huge circumferenceM, and normalizes -0 -> 0.
    const hugeCirc = 1e307;
    const wrappedHuge = wrapOverlookAbsS({ ts0: 1e305, s: 1e306 }, hugeCirc);
    expect(Number.isFinite(wrappedHuge)).toBe(true);
    expect(wrappedHuge).toBeGreaterThanOrEqual(0);
    expect(wrappedHuge).toBeLessThan(hugeCirc);
    expect(Object.is(wrapOverlookAbsS({ ts0: -0, s: -0 }, 10_000), 0)).toBe(true);
    expect(wrapOverlookAbsS([] as unknown as RingPos, 10_000)).toBe(0);

    // Array spec/pos/overlooks guards.
    expect(resolveOverlookOptionBPairs([] as unknown as RingSpec)).toBe(0);
    expect(isOverlookPosInOptionBWindow([] as unknown as RingSpec, { ts0: 0, s: 0 })).toBe(false);
    expect(
      snapOverlookPosToLandStrip([] as unknown as RingSpec, { ts0: 0, s: 0, u: 0, h: 0 }),
    ).toEqual({
      ts0: 0,
      s: 0,
      u: 0,
      h: 0,
    });
    expect(pickNextOverlookIndex(null as unknown as readonly StartView[], null, 0, 1000)).toBe(-1);

    // Deep composedPath editable target & nullish event guard.
    expect(shouldIgnoreOverlookHotkey(null as unknown as KeyboardEvent, undefined)).toBe(true);
    const deepEditableEv = {
      key: 'g',
      defaultPrevented: false,
      repeat: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      target: { tagName: 'DIV' },
      composedPath: () =>
        [{ tagName: 'SPAN' }, { tagName: 'TEXTAREA' }] as unknown as EventTarget[],
    };
    expect(shouldIgnoreOverlookHotkey(deepEditableEv as unknown as KeyboardEvent, undefined)).toBe(
      true,
    );

    // Nullish opts does not crash attachNextOverlook.
    const app = {
      spec: ringSpecFromName('safe-opts', { ringClass: 'ringlet' }).spec,
      started: Promise.resolve(false),
      sim: { send: vi.fn(), on: () => () => {} },
      readLiveView: () => null,
    } as unknown as App;
    const detach = attachNextOverlook(app, null as unknown as AttachNextOverlookOptions);
    expect(() => detach()).not.toThrow();
  });
});
