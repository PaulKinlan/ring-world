import { describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import { attachScaleGuide, isBenchShotSearch, shouldIgnoreScaleGuideHotkey } from './boot.ts';
import { SCALE_GUIDE_CSS } from './overlay.ts';

function makeKeyEvent(over: Partial<KeyboardEvent> = {}): KeyboardEvent {
  return {
    code: 'KeyV',
    defaultPrevented: false,
    repeat: false,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    target: null,
    preventDefault: () => {},
    ...over,
  } as unknown as KeyboardEvent;
}

describe('apps/web/scale-guide/boot (#2022)', () => {
  it('guards KeyV against defaultPrevented, editable activeElement, dialogs, and Clean View', () => {
    const plainDoc = {
      activeElement: null,
      querySelector: () => null,
      documentElement: { classList: { contains: () => false } },
    } as unknown as Document;

    expect(shouldIgnoreScaleGuideHotkey(makeKeyEvent(), plainDoc)).toBe(false);
    expect(shouldIgnoreScaleGuideHotkey(makeKeyEvent({ defaultPrevented: true }), plainDoc)).toBe(
      true,
    );
    expect(shouldIgnoreScaleGuideHotkey(null as unknown as KeyboardEvent, plainDoc)).toBe(true);

    const focusedInputDoc = {
      activeElement: { tagName: 'INPUT', type: 'text', isContentEditable: false },
      querySelector: () => null,
      documentElement: { classList: { contains: () => false } },
    } as unknown as Document;
    expect(shouldIgnoreScaleGuideHotkey(makeKeyEvent(), focusedInputDoc)).toBe(true);

    const cleanHtmlDoc = {
      activeElement: null,
      querySelector: () => null,
      documentElement: { classList: { contains: (c: string) => c === 'aw-clean' } },
    } as unknown as Document;
    expect(shouldIgnoreScaleGuideHotkey(makeKeyEvent(), cleanHtmlDoc)).toBe(true);

    const hiddenUiDoc = {
      activeElement: null,
      querySelector: (sel: string) => (sel === '.aw-ui[hidden]' ? {} : null),
      documentElement: { classList: { contains: () => false } },
    } as unknown as Document;
    expect(shouldIgnoreScaleGuideHotkey(makeKeyEvent(), hiddenUiDoc)).toBe(false);
    const cleanUiDoc = {
      activeElement: null,
      querySelector: (sel: string) => (sel === '.aw-ui.aw-clean' ? {} : null),
      documentElement: { classList: { contains: () => false } },
    } as unknown as Document;
    expect(shouldIgnoreScaleGuideHotkey(makeKeyEvent(), cleanUiDoc)).toBe(true);

    expect(isBenchShotSearch('?benchShot=1')).toBe(true);
    expect(isBenchShotSearch('?flags=scale-guide')).toBe(false);
    expect(isBenchShotSearch(undefined)).toBe(false);
  });

  it('handles rejected app.started cleanly without unhandled rejection', async () => {
    const fakeDoc = {
      defaultView: {
        location: { search: '?flags=scale-guide' },
        addEventListener: () => {},
        removeEventListener: () => {},
        requestAnimationFrame: () => 1,
        cancelAnimationFrame: () => {},
      },
      documentElement: {
        clientWidth: 1280,
        clientHeight: 720,
        classList: { contains: () => false },
      },
    } as unknown as Document;

    const app = {
      address: { ring: 'test', overrides: {}, flags: ['scale-guide'] },
      started: Promise.reject(new Error('boot failed')),
      spec: undefined,
      readLiveView: () => null,
    } as unknown as App;

    const detach = attachScaleGuide(app, fakeDoc);
    await Promise.resolve();
    await Promise.resolve();
    expect(() => detach()).not.toThrow();
    expect(() => detach()).not.toThrow();
  });

  it('guards isComposing, Shadow DOM composedPath, visible vs hidden aria-modal, and throwing querySelector', () => {
    const plainDoc = {
      activeElement: null,
      querySelector: () => null,
      documentElement: { classList: { contains: () => false } },
    } as unknown as Document;

    expect(shouldIgnoreScaleGuideHotkey(makeKeyEvent({ isComposing: true }), plainDoc)).toBe(true);
    expect(
      shouldIgnoreScaleGuideHotkey(
        makeKeyEvent({
          composedPath: () => [{ tagName: 'INPUT', type: 'text', isContentEditable: false }],
        } as unknown as Partial<KeyboardEvent>),
        plainDoc,
      ),
    ).toBe(true);
    expect(
      shouldIgnoreScaleGuideHotkey(
        makeKeyEvent({
          target: {
            tagName: 'INPUT',
            type: 'submit',
            isContentEditable: false,
          } as unknown as EventTarget,
        }),
        plainDoc,
      ),
    ).toBe(false);

    const modalVisibleDoc = {
      activeElement: null,
      querySelector: (sel: string) =>
        sel.includes('[aria-modal="true"]:not([hidden])') ? ({} as Element) : null,
      documentElement: { classList: { contains: () => false } },
    } as unknown as Document;
    expect(shouldIgnoreScaleGuideHotkey(makeKeyEvent(), modalVisibleDoc)).toBe(true);

    const throwingQueryDoc = {
      activeElement: null,
      querySelector: () => {
        throw new Error('bad selector');
      },
      documentElement: { classList: { contains: () => false } },
    } as unknown as Document;
    expect(shouldIgnoreScaleGuideHotkey(makeKeyEvent(), throwingQueryDoc)).toBe(false);

    // IME keyCode 229 & body.aw-clean guard + v2 CSS contracts
    expect(
      shouldIgnoreScaleGuideHotkey(
        makeKeyEvent({ keyCode: 229 } as unknown as Partial<KeyboardEvent>),
        plainDoc,
      ),
    ).toBe(true);
    const cleanBodyDoc = {
      activeElement: null,
      querySelector: () => null,
      documentElement: { classList: { contains: () => false } },
      body: { classList: { contains: (c: string) => c === 'aw-clean' } },
    } as unknown as Document;
    expect(shouldIgnoreScaleGuideHotkey(makeKeyEvent(), cleanBodyDoc)).toBe(true);

    expect(SCALE_GUIDE_CSS).not.toContain('!important');
    expect(SCALE_GUIDE_CSS).toContain('top: 64px;');
    expect(SCALE_GUIDE_CSS).toContain('top: 108px;');
    expect(SCALE_GUIDE_CSS).toContain('top: 152px;');
    expect(SCALE_GUIDE_CSS).toContain('top: 196px;');
    expect(SCALE_GUIDE_CSS).toContain('body:has(.aw-ht-pill:not([hidden])) .aw-scale-guide-bar');
    expect(SCALE_GUIDE_CSS).toContain('body:has(.aw-ra-pill:not([hidden])) .aw-scale-guide-bar');
    expect(SCALE_GUIDE_CSS).toContain('body.aw-clean .aw-scale-guide-bar');
    expect(SCALE_GUIDE_CSS).toContain('@media (max-width: 600px)');
    expect(SCALE_GUIDE_CSS).toContain('100dvw');
    expect(SCALE_GUIDE_CSS).toContain('min-height: 36px;');
    expect(SCALE_GUIDE_CSS).toContain('@media (prefers-reduced-motion: reduce)');
    expect(SCALE_GUIDE_CSS).toContain('@media (forced-colors: active)');
  });

  it('v3: guards spinbutton/contenteditable/throwing composedPath, pauses rAF on visibilitychange & hidden toggle, and resumes cleanly', async () => {
    const plainDoc = {
      activeElement: null,
      querySelector: () => null,
      documentElement: { classList: { contains: () => false } },
    } as unknown as Document;

    // Spinbutton ARIA role, contenteditable ancestor, deep composedPath & throwing composedPath
    expect(
      shouldIgnoreScaleGuideHotkey(
        makeKeyEvent({
          target: {
            tagName: 'DIV',
            getAttribute: (n: string) => (n === 'role' ? 'spinbutton' : null),
          } as unknown as EventTarget,
        }),
        plainDoc,
      ),
    ).toBe(true);
    expect(
      shouldIgnoreScaleGuideHotkey(
        makeKeyEvent({
          composedPath: () => [
            { tagName: 'SPAN' },
            { tagName: 'DIV', closest: () => ({ tagName: 'DIV' }) },
          ],
        } as unknown as Partial<KeyboardEvent>),
        plainDoc,
      ),
    ).toBe(true);
    expect(
      shouldIgnoreScaleGuideHotkey(
        makeKeyEvent({
          composedPath: () => {
            throw new Error('synthetic');
          },
        } as unknown as Partial<KeyboardEvent>),
        plainDoc,
      ),
    ).toBe(false);

    // Visibilitychange & toggle pause/resume rAF loop cleanly
    let hidden = false;
    let rafSeq = 1;
    const rafQueue = new Map<number, FrameRequestCallback>();
    const cancelled: number[] = [];
    const docListeners = new Map<string, Set<() => void>>();
    const winListeners = new Map<string, Set<(e: KeyboardEvent) => void>>();

    const makeEl = () => ({
      id: '',
      className: '',
      type: '',
      hidden: false,
      textContent: '',
      dataset: {} as Record<string, string>,
      style: {} as Record<string, string>,
      attributes: new Map<string, string>(),
      setAttribute(k: string, v: string) {
        this.attributes.set(k, v);
      },
      append() {},
      remove() {},
      addEventListener() {},
      removeEventListener() {},
    });

    const fakeWin = {
      location: { search: '?flags=scale-guide' },
      innerWidth: 1280,
      innerHeight: 720,
      addEventListener(t: string, fn: (e: KeyboardEvent) => void) {
        let s = winListeners.get(t);
        if (!s) {
          s = new Set();
          winListeners.set(t, s);
        }
        s.add(fn);
      },
      removeEventListener(t: string, fn: (e: KeyboardEvent) => void) {
        winListeners.get(t)?.delete(fn);
      },
      requestAnimationFrame(cb: FrameRequestCallback) {
        const id = rafSeq++;
        rafQueue.set(id, cb);
        return id;
      },
      cancelAnimationFrame(id: number) {
        cancelled.push(id);
        rafQueue.delete(id);
      },
    };
    const fakeDoc = {
      defaultView: fakeWin,
      get hidden() {
        return hidden;
      },
      head: makeEl(),
      body: makeEl(),
      documentElement: {
        clientWidth: 1280,
        clientHeight: 720,
        classList: { contains: () => false },
      },
      activeElement: null,
      getElementById: () => null,
      querySelector: () => null,
      createElement: () => makeEl(),
      createElementNS: () => makeEl(),
      addEventListener(t: string, fn: () => void) {
        let s = docListeners.get(t);
        if (!s) {
          s = new Set();
          docListeners.set(t, s);
        }
        s.add(fn);
      },
      removeEventListener(t: string, fn: () => void) {
        docListeners.get(t)?.delete(fn);
      },
    } as unknown as Document;

    const app = {
      address: { ring: 'test', overrides: {}, flags: ['scale-guide'] },
      started: Promise.resolve(true),
      spec: {
        name: 'test',
        ringClass: 'tuned',
        ends: 'rim',
        radiusM: 41_721,
        widthM: 64_000,
        circumferenceM: 262_144,
      },
      readLiveView: () => ({ tick: 1, pos: { ts0: 0, s: 0, u: 0, h: 10 }, look: [0, 0] }),
      onRingChange: () => () => {},
    } as unknown as App;

    const detach = attachScaleGuide(app, fakeDoc);
    await Promise.resolve();
    await Promise.resolve();
    expect(rafQueue.size).toBe(1);

    // Tab hidden cancels active rAF immediately
    hidden = true;
    for (const fn of docListeners.get('visibilitychange') ?? []) fn();
    expect(rafQueue.size).toBe(0);
    expect(cancelled.length).toBeGreaterThanOrEqual(1);

    // Tab visible resumes rAF cleanly
    hidden = false;
    for (const fn of docListeners.get('visibilitychange') ?? []) fn();
    expect(rafQueue.size).toBe(1);

    // Toggling off via KeyV pauses rAF; toggling back on resumes it
    for (const fn of winListeners.get('keydown') ?? []) fn(makeKeyEvent());
    expect(rafQueue.size).toBe(0);
    for (const fn of winListeners.get('keydown') ?? []) fn(makeKeyEvent());
    expect(rafQueue.size).toBe(1);

    detach();
    expect(rafQueue.size).toBe(0);
    expect(docListeners.get('visibilitychange')?.size ?? 0).toBe(0);
    expect(winListeners.get('keydown')?.size ?? 0).toBe(0);
  });
});
