import type { MainToSim, RingSpec } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import {
  attachQuickJump,
  QUICK_JUMP_CSS,
  QUICK_JUMP_STYLE_ID,
  resolveQuickJumpKeyAction,
} from './boot.ts';

describe('resolveQuickJumpKeyAction', () => {
  const baseEv = (over: Partial<KeyboardEvent> & { composedPath?: () => EventTarget[] } = {}) => ({
    key: 't',
    code: 'KeyT',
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
      bodyClean?: boolean;
      hidden?: boolean;
      rootClean?: boolean;
    } = {},
  ) => ({
    activeElement: (opts.activeElement ?? null) as Element | null,
    documentElement: {
      classList: { contains: (c: string) => Boolean(opts.rootClean && c === 'aw-clean') },
    },
    body: {
      classList: { contains: (c: string) => Boolean(opts.bodyClean && c === 'aw-clean') },
    },
    querySelector(sel: string) {
      if (sel.includes('dialog[open]') && opts.modal) return {} as Element;
      if (sel.includes('[aria-modal="true"]') && opts.ariaModal) return {} as Element;
      if ((sel === '.aw-ui.aw-clean' || sel === '.aw-clean') && opts.clean) return {} as Element;
      if (sel === '.aw-ui[hidden]' && opts.hidden) return {} as Element;
      return null;
    },
  });

  it('guards IME composition, Shadow DOM inputs, contenteditable, modals, and Clean View', () => {
    expect(resolveQuickJumpKeyAction(baseEv(), false, makeDoc())).toBe('toggle');
    expect(resolveQuickJumpKeyAction(baseEv({ key: 'y', code: 'KeyY' }), false, makeDoc())).toBe(
      'toggle',
    );
    expect(resolveQuickJumpKeyAction(baseEv({ shiftKey: true }), false, makeDoc())).toBe('ignore');
    expect(resolveQuickJumpKeyAction(baseEv({ isComposing: true }), false, makeDoc())).toBe(
      'ignore',
    );
    expect(
      resolveQuickJumpKeyAction(
        baseEv({
          target: { tagName: 'CUSTOM-EL' } as unknown as EventTarget,
          composedPath: () => [{ tagName: 'TEXTAREA' } as unknown as EventTarget],
        }),
        false,
        makeDoc(),
      ),
    ).toBe('ignore');
    expect(
      resolveQuickJumpKeyAction(
        baseEv({
          target: {
            tagName: 'DIV',
            getAttribute: (k: string) => (k === 'contenteditable' ? 'plaintext-only' : null),
          } as unknown as EventTarget,
        }),
        false,
        makeDoc(),
      ),
    ).toBe('ignore');
    expect(resolveQuickJumpKeyAction(baseEv(), false, makeDoc({ ariaModal: true }))).toBe('ignore');
    expect(resolveQuickJumpKeyAction(baseEv(), false, makeDoc({ clean: true }))).toBe('ignore');
    expect(resolveQuickJumpKeyAction(baseEv(), false, makeDoc({ hidden: true }))).toBe('toggle');
    expect(resolveQuickJumpKeyAction(baseEv(), false, makeDoc({ rootClean: true }))).toBe('ignore');
    expect(resolveQuickJumpKeyAction(baseEv(), false, makeDoc({ bodyClean: true }))).toBe('ignore');
    expect(resolveQuickJumpKeyAction(baseEv({ keyCode: 229 }), false, makeDoc())).toBe('ignore');
    expect(QUICK_JUMP_STYLE_ID).toBe('aw-quick-jump-style');
    expect(QUICK_JUMP_CSS).not.toContain('!important');
    expect(QUICK_JUMP_CSS).not.toContain('.aw-ui[hidden]');
    expect(QUICK_JUMP_CSS).toContain('@media (forced-colors: active)');
    expect(QUICK_JUMP_CSS).toContain('@media (prefers-reduced-motion: reduce)');
    expect(QUICK_JUMP_CSS).toContain('@media (max-width: 600px)');
  });

  it('blocks Enter/Space confirm behind open modal, Clean View, or Shadow DOM interactive target', () => {
    const enterEv = baseEv({ key: 'Enter', code: 'Enter' });
    expect(resolveQuickJumpKeyAction(enterEv, true, makeDoc())).toBe('confirm');
    expect(resolveQuickJumpKeyAction(enterEv, true, makeDoc({ ariaModal: true }))).toBe('ignore');
    expect(resolveQuickJumpKeyAction(enterEv, true, makeDoc({ rootClean: true }))).toBe('ignore');
    expect(
      resolveQuickJumpKeyAction(
        {
          ...enterEv,
          composedPath: () => [{ tagName: 'BUTTON' } as unknown as EventTarget],
        },
        true,
        makeDoc(),
      ),
    ).toBe('ignore');
    expect(
      resolveQuickJumpKeyAction(baseEv({ key: 'Escape', code: 'Escape' }), true, makeDoc()),
    ).toBe('cancel');
    expect(
      resolveQuickJumpKeyAction(
        baseEv({ key: 'Escape', code: 'Escape' }),
        true,
        makeDoc({ modal: true }),
      ),
    ).toBe('ignore');
  });
});

describe('attachQuickJump lifecycle, modal auto-deactivation, and cleanup guards', () => {
  const origDoc = globalThis.document;
  const origWin = globalThis.window;

  afterEach(() => {
    if (origDoc === undefined) delete (globalThis as { document?: unknown }).document;
    else globalThis.document = origDoc;
    if (origWin === undefined) delete (globalThis as { window?: unknown }).window;
    else globalThis.window = origWin;
  });

  function installFakeDom() {
    const winTarget = new EventTarget();
    (winTarget as unknown as { innerWidth: number; innerHeight: number }).innerWidth = 1000;
    (winTarget as unknown as { innerWidth: number; innerHeight: number }).innerHeight = 600;
    const state = { modalOpen: false };
    const created: Array<{
      tag: string;
      dataset: Record<string, string>;
      hidden: boolean;
      textContent: string;
      style: Record<string, string>;
      removed: boolean;
      listeners: Map<string, Array<(ev: unknown) => void>>;
      setAttribute: (k: string, v: string) => void;
      getAttribute: (k: string) => string | null;
      addEventListener: (t: string, fn: (ev: unknown) => void) => void;
      dispatch: (t: string, ev?: Record<string, unknown>) => void;
      getBoundingClientRect: () => { width: number; height: number };
      append: (...args: unknown[]) => void;
      remove: () => void;
    }> = [];

    const doc = {
      activeElement: null,
      defaultView: winTarget,
      documentElement: { classList: { contains: () => false } },
      body: { append: () => {} },
      querySelector: (sel: string) => (sel.includes('dialog[open]') && state.modalOpen ? {} : null),
      createElement: (tag: string) => {
        const attrs = new Map<string, string>();
        const listeners = new Map<string, Array<(ev: unknown) => void>>();
        const el = {
          tag,
          type: '',
          dataset: {} as Record<string, string>,
          hidden: false,
          textContent: '',
          offsetWidth: 0,
          style: {} as Record<string, string>,
          parentElement: null,
          removed: false,
          listeners,
          setAttribute: (k: string, v: string) => attrs.set(k, v),
          getAttribute: (k: string) => attrs.get(k) ?? null,
          addEventListener: (t: string, fn: (ev: unknown) => void) => {
            const list = listeners.get(t) ?? [];
            list.push(fn);
            listeners.set(t, list);
          },
          dispatch: (t: string, ev: Record<string, unknown> = {}) => {
            for (const fn of listeners.get(t) ?? []) {
              fn({ preventDefault: () => {}, stopPropagation: () => {}, ...ev });
            }
          },
          getBoundingClientRect: () => ({ width: 220, height: 28 }),
          append: () => {},
          remove: () => {
            el.removed = true;
          },
        };
        created.push(el);
        return el;
      },
    };
    globalThis.document = doc as unknown as Document;
    globalThis.window = winTarget as unknown as Window & typeof globalThis;
    return { winTarget, created, state };
  }

  it('rejects non-finite view poses, deactivates when a modal opens mid-aim, and survives throwing cleanup', async () => {
    const { winTarget, created, state } = installFakeDom();
    const spec: RingSpec = ringSpecFromName('amber-hollow', { ringClass: 'small' }).spec;
    const sent: MainToSim[] = [];
    let viewCb: ((m: { pos: unknown; look: unknown }) => void) | undefined;

    const app = {
      spec,
      started: Promise.resolve(true),
      exitPointerLock: () => {
        throw new Error('pointer lock unsupported');
      },
      readLiveView: () => null,
      onRingChange: () => () => {
        throw new Error('ring unsub error');
      },
      sim: {
        send: (m: MainToSim) => sent.push(m),
        on: (_type: string, fn: (m: { pos: unknown; look: unknown }) => void) => {
          viewCb = fn;
          return () => {};
        },
      },
    } as unknown as App;

    const resolveTarget = vi.fn(() => ({
      kind: 'ground' as const,
      distanceM: 120,
      pos: { ts0: 0, s: 120, u: 0, h: 5 },
      sector: 'kalo-ri',
      materialId: 2,
    }));

    const stop = attachQuickJump(app, { hoverThrottleMs: 0, resolveTarget });
    await app.started;
    await Promise.resolve();

    const btn = created[0];
    const overlay = created[1];
    expect(btn?.dataset.flag).toBe('quick-jump');
    expect(overlay?.dataset.flag).toBe('quick-jump-overlay');

    // Poisoned sim view updates with NaN coordinates are ignored; good pose enables resolveTarget.
    viewCb?.({ pos: { ts0: Number.NaN, s: 0, u: 0, h: 0 }, look: [0, 0] });
    winTarget.dispatchEvent(Object.assign(new Event('keydown'), { key: 't', code: 'KeyT' }));
    expect(overlay?.hidden).toBe(false);
    expect(resolveTarget).not.toHaveBeenCalled();

    // Valid pose now evaluates target.
    viewCb?.({ pos: { ts0: 0, s: 10, u: 0, h: 5 }, look: [0, 0] });
    overlay?.dispatch('pointermove', { clientX: 500, clientY: 300 });
    expect(resolveTarget).toHaveBeenCalledTimes(1);

    // If a modal opens while targeting, hovering/clicking auto-deactivates instead of teleporting.
    state.modalOpen = true;
    overlay?.dispatch('pointerdown', { button: 0, clientX: 500, clientY: 300 });
    expect(overlay?.hidden).toBe(true);
    expect(sent).toHaveLength(0);

    // Cleanup completes all DOM removals even when onRingChange's disposer throws.
    expect(() => stop()).not.toThrow();
    expect(overlay?.removed).toBe(true);
    expect(btn?.removed).toBe(true);
  });
});
