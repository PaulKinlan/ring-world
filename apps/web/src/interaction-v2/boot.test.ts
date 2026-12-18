import type { MainToSim } from '@arcward/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App, AppOptions } from '../app.ts';
import interactionV2Flag from '../flags/interaction-v2.ts';
import {
  attachInteractionV2,
  hasOpenModal,
  INTERACTION_V2_CSS,
  isCleanView,
  resolveInteractionV2Key,
  stepDoubleSpace,
} from './boot.ts';

describe('interaction-v2 flag configure()', () => {
  it('sets lockOnClick: false, enables dragLook/touch, and composes traversal-feel unless opted out', () => {
    const opts = {
      location: { pathname: '/', search: '?flags=interaction-v2', hash: '' },
      workerFlags: ['render-terrain'],
    } as unknown as AppOptions;
    interactionV2Flag.configure?.(opts);
    expect(opts.inputOptions?.lockOnClick).toBe(false);
    expect(opts.inputOptions?.dragLook).toBeDefined();
    expect(opts.inputOptions?.touch).toBeDefined();
    expect(opts.workerFlags).toContain('traversal-feel');

    const optOut = {
      location: { pathname: '/', search: '?flags=interaction-v2,no-traversal-feel', hash: '' },
      workerFlags: ['render-terrain'],
    } as unknown as AppOptions;
    interactionV2Flag.configure?.(optOut);
    expect(optOut.inputOptions?.lockOnClick).toBe(false);
    expect(optOut.workerFlags).not.toContain('traversal-feel');
  });
});

describe('resolveInteractionV2Key & stepDoubleSpace', () => {
  const baseEv = (over: Partial<KeyboardEvent> & { composedPath?: () => EventTarget[] } = {}) => ({
    key: 'v',
    code: 'KeyV',
    defaultPrevented: false,
    repeat: false,
    isComposing: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    target: null,
    ...over,
  });

  const makeDoc = (
    opts: {
      activeElement?: unknown;
      modal?: boolean;
      ariaModal?: boolean;
      clean?: boolean;
      rootClean?: boolean;
    } = {},
  ) => ({
    activeElement: (opts.activeElement ?? null) as Element | null,
    documentElement: {
      classList: { contains: (c: string) => Boolean(opts.rootClean && c === 'aw-clean') },
    },
    querySelector(sel: string) {
      if (sel.includes('dialog[open]') && opts.modal) return {} as Element;
      if (sel.includes('[aria-modal="true"]') && opts.ariaModal) return {} as Element;
      if (sel === '.aw-ui.aw-clean' && opts.clean) return {} as Element;
      return null;
    },
  });

  it('classifies V cruise, S brake, L pointer lock, and Space tap with full modal/IME/Shadow-DOM/Clean-View guards', () => {
    expect(resolveInteractionV2Key(baseEv(), false, makeDoc())).toBe('toggle-cruise');
    expect(resolveInteractionV2Key(baseEv({ code: 'KeyS', key: 's' }), false, makeDoc())).toBe(
      'ignore',
    );
    expect(resolveInteractionV2Key(baseEv({ code: 'KeyS', key: 's' }), true, makeDoc())).toBe(
      'cancel-cruise',
    );
    expect(
      resolveInteractionV2Key(baseEv({ code: 'ArrowDown', key: 'ArrowDown' }), true, makeDoc()),
    ).toBe('cancel-cruise');
    expect(resolveInteractionV2Key(baseEv({ code: 'KeyL', key: 'l' }), false, makeDoc())).toBe(
      'toggle-lock',
    );
    expect(resolveInteractionV2Key(baseEv({ code: 'Space', key: ' ' }), false, makeDoc())).toBe(
      'space-tap',
    );

    // Guards: IME, Shadow DOM input, contenteditable, modal, Clean View, modifiers, interactive button Space.
    expect(resolveInteractionV2Key(baseEv({ isComposing: true }), false, makeDoc())).toBe('ignore');
    expect(resolveInteractionV2Key(baseEv({ repeat: true }), false, makeDoc())).toBe('ignore');
    expect(resolveInteractionV2Key(baseEv({ ctrlKey: true }), false, makeDoc())).toBe('ignore');
    expect(resolveInteractionV2Key(baseEv({ shiftKey: true }), false, makeDoc())).toBe('ignore');
    expect(
      resolveInteractionV2Key(
        baseEv({
          target: { tagName: 'CUSTOM-INPUT' } as unknown as EventTarget,
          composedPath: () => [{ tagName: 'INPUT', type: 'text' } as unknown as EventTarget],
        }),
        false,
        makeDoc(),
      ),
    ).toBe('ignore');
    expect(resolveInteractionV2Key(baseEv(), false, makeDoc({ modal: true }))).toBe('ignore');
    expect(resolveInteractionV2Key(baseEv(), false, makeDoc({ ariaModal: true }))).toBe('ignore');
    expect(resolveInteractionV2Key(baseEv(), false, makeDoc({ clean: true }))).toBe('ignore');
    expect(resolveInteractionV2Key(baseEv(), false, makeDoc({ rootClean: true }))).toBe('ignore');
    expect(
      resolveInteractionV2Key(
        baseEv({
          code: 'Space',
          key: ' ',
          target: { tagName: 'BUTTON' } as unknown as EventTarget,
        }),
        false,
        makeDoc(),
      ),
    ).toBe('ignore');
  });

  it('detects double-tap Space within the window and resets cleanly afterwards or on non-finite timestamps', () => {
    const first = stepDoubleSpace(-1, 1000, 280);
    expect(first).toEqual({ toggled: false, nextLastMs: 1000 });
    const tooSlow = stepDoubleSpace(first.nextLastMs, 1350, 280);
    expect(tooSlow).toEqual({ toggled: false, nextLastMs: 1350 });
    const doubleTap = stepDoubleSpace(tooSlow.nextLastMs, 1550, 280);
    expect(doubleTap).toEqual({ toggled: true, nextLastMs: -1 });
    expect(stepDoubleSpace(1000, Number.NaN, 280)).toEqual({ toggled: false, nextLastMs: -1 });
  });
});

describe('attachInteractionV2 lifecycle & cruise guards', () => {
  const origDoc = globalThis.document;
  const origWin = globalThis.window;
  const origKeyEv = globalThis.KeyboardEvent;

  afterEach(() => {
    if (origDoc === undefined) delete (globalThis as { document?: unknown }).document;
    else globalThis.document = origDoc;
    if (origWin === undefined) delete (globalThis as { window?: unknown }).window;
    else globalThis.window = origWin;
    if (origKeyEv === undefined) delete (globalThis as { KeyboardEvent?: unknown }).KeyboardEvent;
    else globalThis.KeyboardEvent = origKeyEv;
  });

  it('toggles Walk<->Fly on double-Space, drives cruise without keyboard events, releases on blur/dispose, and cleans up', async () => {
    const winTarget = new EventTarget();
    const docTarget = new EventTarget();
    const created: Array<{
      tag: string;
      hidden: boolean;
      removed: boolean;
      textContent: string;
      dataset: Record<string, string>;
      attrs: Map<string, string>;
      click: () => void;
    }> = [];

    class FakeKeyboardEvent extends Event {
      readonly code: string;
      readonly key: string;
      readonly repeat: boolean;
      readonly ctrlKey: boolean;
      readonly metaKey: boolean;
      readonly altKey: boolean;
      readonly shiftKey: boolean;
      readonly isComposing: boolean;
      constructor(type: string, init: KeyboardEventInit = {}) {
        super(type, { bubbles: init.bubbles, cancelable: init.cancelable });
        this.code = init.code ?? '';
        this.key = init.key ?? '';
        this.repeat = Boolean(init.repeat);
        this.ctrlKey = Boolean(init.ctrlKey);
        this.metaKey = Boolean(init.metaKey);
        this.altKey = Boolean(init.altKey);
        this.shiftKey = Boolean(init.shiftKey);
        this.isComposing = Boolean(init.isComposing);
      }
    }
    globalThis.KeyboardEvent = FakeKeyboardEvent as unknown as typeof KeyboardEvent;

    let pointerLocked = false;
    const fakeDoc = Object.assign(docTarget, {
      activeElement: null,
      visibilityState: 'visible',
      documentElement: { classList: { contains: () => false }, append: () => {} },
      head: { append: () => {} },
      body: { append: () => {} },
      getElementById: () => null,
      querySelector: () => null,
      createElement: (tag: string) => {
        const attrs = new Map<string, string>();
        const listeners = new Map<string, Array<() => void>>();
        const el = {
          tag,
          id: '',
          type: '',
          className: '',
          title: '',
          hidden: false,
          removed: false,
          textContent: '',
          dataset: {} as Record<string, string>,
          style: { cssText: '' },
          parentElement: null,
          attrs,
          setAttribute: (k: string, v: string) => attrs.set(k, v),
          getAttribute: (k: string) => attrs.get(k) ?? null,
          addEventListener: (t: string, fn: () => void) => {
            const list = listeners.get(t) ?? [];
            list.push(fn);
            listeners.set(t, list);
          },
          click: () => {
            for (const fn of listeners.get('click') ?? []) fn();
          },
          append: () => {},
          remove: () => {
            el.removed = true;
          },
        };
        created.push(el);
        return el;
      },
    });
    Object.defineProperty(fakeDoc, 'pointerLockElement', {
      configurable: true,
      get: () => (pointerLocked ? ({} as Element) : null),
    });
    globalThis.document = fakeDoc as unknown as Document;
    globalThis.window = winTarget as unknown as Window & typeof globalThis;

    const sent: MainToSim[] = [];
    let mode: 'walk' | 'fly' = 'walk';
    const setCruise = vi.fn(() => true);
    const requestPointerLock = vi.fn(() => {
      pointerLocked = true;
      docTarget.dispatchEvent(new Event('pointerlockchange'));
    });
    const exitPointerLock = vi.fn(() => {
      pointerLocked = false;
      docTarget.dispatchEvent(new Event('pointerlockchange'));
    });

    const app = {
      flags: ['interaction-v2'],
      started: Promise.resolve(true),
      sim: {
        send: (msg: MainToSim) => {
          sent.push(msg);
          if (msg.type === 'setMode') mode = msg.mode;
        },
        on: () => () => {},
      },
      input: { requestPointerLock, setCruise },
      exitPointerLock,
      readCurrentView: () => ({
        pos: { ts0: 0, s: 0, u: 0, h: 2 },
        look: [0, 0] as const,
        timeS: 0,
        mode,
      }),
      onRingChange: () => () => {
        throw new Error('ring cleanup error');
      },
    } as unknown as App;

    const syntheticW: string[] = [];
    winTarget.addEventListener('keydown', (e) => {
      if ((e as FakeKeyboardEvent).code === 'KeyW') syntheticW.push('down');
    });
    winTarget.addEventListener('keyup', (e) => {
      if ((e as FakeKeyboardEvent).code === 'KeyW') syntheticW.push('up');
    });

    let now = 1000;
    const stop = attachInteractionV2(app, { doubleSpaceMs: 280, now: () => now });
    await app.started;
    await Promise.resolve();

    // 1. Double-tap Space toggles Walk -> Fly, then Fly -> Walk.
    winTarget.dispatchEvent(new FakeKeyboardEvent('keydown', { code: 'Space', key: ' ' }));
    expect(sent).toHaveLength(0);
    now = 1180;
    winTarget.dispatchEvent(new FakeKeyboardEvent('keydown', { code: 'Space', key: ' ' }));
    expect(sent).toEqual([{ v: 1, type: 'setMode', mode: 'fly' }]);

    now = 2000;
    winTarget.dispatchEvent(new FakeKeyboardEvent('keydown', { code: 'Space', key: ' ' }));
    now = 2150;
    winTarget.dispatchEvent(new FakeKeyboardEvent('keydown', { code: 'Space', key: ' ' }));
    expect(sent).toEqual([
      { v: 1, type: 'setMode', mode: 'fly' },
      { v: 1, type: 'setMode', mode: 'walk' },
    ]);

    // 2. V engages forward movement without simulating keys. Blur releases it.
    winTarget.dispatchEvent(new FakeKeyboardEvent('keydown', { code: 'KeyV', key: 'v' }));
    expect(syntheticW).toEqual([]);
    expect(setCruise).toHaveBeenLastCalledWith(expect.any(Function));
    winTarget.dispatchEvent(new Event('blur'));
    expect(setCruise).toHaveBeenLastCalledWith(null);

    // 3. Pressing L locks and unlocks cursor; reticle hides while pointer-locked.
    const reticle = created.find((el) => el.dataset.flag === 'interaction-v2-reticle');
    expect(reticle?.hidden).toBe(false);
    winTarget.dispatchEvent(new FakeKeyboardEvent('keydown', { code: 'KeyL', key: 'l' }));
    expect(requestPointerLock).toHaveBeenCalledTimes(1);
    expect(reticle?.hidden).toBe(true);
    winTarget.dispatchEvent(new FakeKeyboardEvent('keydown', { code: 'KeyL', key: 'l' }));
    expect(exitPointerLock).toHaveBeenCalledTimes(1);
    expect(reticle?.hidden).toBe(false);

    // 4. Cruise active at teardown cleanly releases forward movement and removes DOM even if onRingChange throws.
    winTarget.dispatchEvent(new FakeKeyboardEvent('keydown', { code: 'KeyV', key: 'v' }));
    expect(setCruise).toHaveBeenLastCalledWith(expect.any(Function));
    expect(() => stop()).not.toThrow();
    expect(setCruise).toHaveBeenLastCalledWith(null);
    expect(syntheticW).toEqual([]);
    expect(reticle?.removed).toBe(true);
  });

  it('enforces #5106 CSS (zero !important, 5 Clean View selectors, mobile 36px), IME 229 & full composedPath()', () => {
    expect(INTERACTION_V2_CSS).not.toContain('!important');
    expect(INTERACTION_V2_CSS).toContain('html.aw-clean .aw-iv2-reticle');
    expect(INTERACTION_V2_CSS).toContain('body.aw-clean .aw-iv2-pill');
    expect(INTERACTION_V2_CSS).toContain('.aw-clean .aw-iv2-pill');
    expect(INTERACTION_V2_CSS).toContain('.aw-ui.aw-clean .aw-iv2-pill');
    expect(INTERACTION_V2_CSS).toContain('body:has(.aw-ui.aw-clean) .aw-iv2-pill');
    expect(INTERACTION_V2_CSS.indexOf('@media (max-width: 680px)')).toBeGreaterThan(-1);
    expect(INTERACTION_V2_CSS.indexOf('@media (max-width: 680px)')).toBeLessThan(
      INTERACTION_V2_CSS.indexOf('@media (forced-colors: active)'),
    );

    // IME keyCode === 229 and nested editable composedPath()[1] are ignored.
    const cleanDoc = {
      activeElement: null,
      documentElement: { classList: { contains: () => false } },
      body: { classList: { contains: () => false } },
      querySelector: () => null,
    };
    expect(
      resolveInteractionV2Key(
        {
          key: 'v',
          code: 'KeyV',
          defaultPrevented: false,
          repeat: false,
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          shiftKey: false,
          target: null,
          keyCode: 229,
        },
        false,
        cleanDoc,
      ),
    ).toBe('ignore');
    expect(
      resolveInteractionV2Key(
        {
          key: 'v',
          code: 'KeyV',
          defaultPrevented: false,
          repeat: false,
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          shiftKey: false,
          target: null,
          composedPath: () => [
            { tagName: 'SPAN' } as unknown as EventTarget,
            { tagName: 'INPUT', type: 'text' } as unknown as EventTarget,
          ],
        },
        false,
        cleanDoc,
      ),
    ).toBe('ignore');

    // Throwing querySelector and body.aw-clean are handled safely.
    expect(
      hasOpenModal({
        querySelector: () => {
          throw new Error('selector boom');
        },
      }),
    ).toBe(false);
    expect(
      isCleanView({
        body: { classList: { contains: (c: string) => c === 'aw-clean' } },
      }),
    ).toBe(true);
  });
});
