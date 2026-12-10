import type { RenderPass, WorkerScope } from '@arcward/core';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import flag, { CRAFT_GHOST_FLAG } from '../flags/craft-ghost.ts';
import { attachCraftGhost, isCleanViewActive, shouldIgnoreGhostKeyEvent } from './boot.ts';
import { attachCraftGhostRenderBridge, createCraftGhostSender } from './render-bridge.ts';

// Flush lazy flag import() calls before Vitest tears down this worker (#4662, #4723).
afterEach(async () => {
  await vi.dynamicImportSettled();
});

interface StubNode {
  tagName: string;
  id: string;
  type: string;
  className: string;
  textContent: string;
  isContentEditable?: boolean;
  attributes: Map<string, string>;
  children: StubNode[];
  listeners: Map<string, Set<(ev: unknown) => void>>;
  classList: { contains(c: string): boolean };
  setAttribute(k: string, v: string): void;
  getAttribute(k: string): string | null;
  appendChild(child: StubNode): StubNode;
  addEventListener(type: string, fn: (ev: unknown) => void): void;
  removeListener?: (type: string, fn: (ev: unknown) => void) => void;
  removeEventListener(type: string, fn: (ev: unknown) => void): void;
  click(): void;
  remove(): void;
  contains(node: unknown): boolean;
}

function makeNode(tagName: string): StubNode {
  const classes = new Set<string>();
  const node: StubNode = {
    tagName: tagName.toUpperCase(),
    id: '',
    type: '',
    get className() {
      return [...classes].join(' ');
    },
    set className(v: string) {
      classes.clear();
      for (const part of v.split(/\s+/)) {
        if (part) classes.add(part);
      }
    },
    textContent: '',
    attributes: new Map<string, string>(),
    children: [],
    listeners: new Map(),
    classList: {
      contains: (c: string) => classes.has(c),
    },
    setAttribute(k: string, v: string) {
      node.attributes.set(k, v);
    },
    getAttribute(k: string) {
      return node.attributes.get(k) ?? null;
    },
    appendChild(child: StubNode) {
      node.children.push(child);
      return child;
    },
    addEventListener(type: string, fn: (ev: unknown) => void) {
      let set = node.listeners.get(type);
      if (!set) {
        set = new Set();
        node.listeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: (ev: unknown) => void) {
      node.listeners.get(type)?.delete(fn);
    },
    click() {
      for (const fn of node.listeners.get('click') ?? []) fn({});
    },
    remove() {},
    contains(other: unknown) {
      if (other === node) return true;
      return node.children.some((c) => c.contains(other));
    },
  };
  return node;
}

function createFakeDomEnv() {
  const htmlClasses = new Set<string>();
  let cleanUiPresent = false;
  let openModalDialogCount = 0;
  let ariaModalOpen = false;
  let activeElement: unknown = null;
  const styles = new Map<string, StubNode>();
  const head = makeNode('head');
  const body = makeNode('body');
  head.appendChild = (child: StubNode) => {
    head.children.push(child);
    if (child.id) {
      styles.set(child.id, child);
      child.remove = () => {
        styles.delete(child.id);
      };
    }
    return child;
  };

  const doc = {
    documentElement: {
      classList: {
        contains: (c: string) => htmlClasses.has(c),
        add: (c: string) => {
          htmlClasses.add(c);
        },
        remove: (c: string) => {
          htmlClasses.delete(c);
        },
      },
    },
    head,
    body,
    get activeElement() {
      return activeElement;
    },
    set activeElement(v: unknown) {
      activeElement = v;
    },
    getElementById: (id: string) => styles.get(id) ?? null,
    createElement: (tag: string) => makeNode(tag),
    querySelector: (selector: string) => {
      if (selector === '.aw-ui.aw-clean') return cleanUiPresent ? makeNode('div') : null;
      if (selector === 'dialog[open]') return openModalDialogCount > 0 ? makeNode('dialog') : null;
      if (selector === '[aria-modal="true"]:not([hidden])') {
        return ariaModalOpen ? makeNode('div') : null;
      }
      return null;
    },
    querySelectorAll: (selector: string) => {
      if (selector === 'dialog[open]') {
        return Array.from({ length: openModalDialogCount }, () => ({
          matches: (s: string) => s === 'dialog:modal',
        }));
      }
      return [];
    },
  };

  const winListeners = new Map<string, Set<(ev: unknown) => void>>();
  let nextRafId = 1;
  const rafQueue = new Map<number, (ms: number) => void>();
  const cancelledRafs: number[] = [];

  const win = {
    addEventListener(type: string, fn: (ev: unknown) => void) {
      let set = winListeners.get(type);
      if (!set) {
        set = new Set();
        winListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: (ev: unknown) => void) {
      winListeners.get(type)?.delete(fn);
    },
    dispatchKey(partial: Partial<KeyboardEvent> & { composedPath?: () => unknown[] }) {
      let prevented = false;
      const ev = {
        code: 'KeyR',
        key: 'R',
        shiftKey: true,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        repeat: false,
        defaultPrevented: false,
        isComposing: false,
        keyCode: 82,
        target: body,
        preventDefault() {
          prevented = true;
        },
        ...partial,
      } as unknown as KeyboardEvent;
      for (const fn of [...(winListeners.get('keydown') ?? [])]) {
        fn(ev);
      }
      return prevented;
    },
    requestAnimationFrame(cb: (ms: number) => void) {
      const id = nextRafId++;
      rafQueue.set(id, cb);
      return id;
    },
    cancelAnimationFrame(id: number) {
      cancelledRafs.push(id);
      rafQueue.delete(id);
    },
    stepFrame(ms: number) {
      const cbs = [...rafQueue.values()];
      rafQueue.clear();
      for (const cb of cbs) cb(ms);
    },
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
  };

  return {
    doc,
    win,
    styles,
    body,
    cancelledRafs,
    setHtmlClean(v: boolean) {
      if (v) htmlClasses.add('aw-clean');
      else htmlClasses.delete('aw-clean');
    },
    setUiClean(v: boolean) {
      cleanUiPresent = v;
    },
    setOpenModalCount(n: number) {
      openModalDialogCount = n;
    },
    setAriaModalOpen(v: boolean) {
      ariaModalOpen = v;
    },
  };
}

describe('craft-ghost boot guards, lifecycle, flag wiring & bridge hardening', () => {
  it('enforces #5106 Clean View, modal, Shadow DOM, and IME guards and blocks CSS without .aw-ui[hidden]', () => {
    const env = createFakeDomEnv();
    const keyEv = (over: Record<string, unknown> = {}) =>
      ({
        isComposing: false,
        keyCode: 82,
        target: env.body,
        ...over,
      }) as unknown as KeyboardEvent;

    expect(isCleanViewActive(env.doc as unknown as Document)).toBe(false);
    expect(shouldIgnoreGhostKeyEvent(keyEv(), env.doc as unknown as Document)).toBe(false);

    // Partial stub document without querySelector must not block hotkey.
    expect(shouldIgnoreGhostKeyEvent(keyEv(), {} as Document)).toBe(false);

    // Both html.aw-clean AND .aw-ui.aw-clean trigger Clean View suppression.
    env.setHtmlClean(true);
    expect(isCleanViewActive(env.doc as unknown as Document)).toBe(true);
    expect(shouldIgnoreGhostKeyEvent(keyEv(), env.doc as unknown as Document)).toBe(true);
    env.setHtmlClean(false);

    env.setUiClean(true);
    expect(isCleanViewActive(env.doc as unknown as Document)).toBe(true);
    expect(shouldIgnoreGhostKeyEvent(keyEv(), env.doc as unknown as Document)).toBe(true);
    env.setUiClean(false);

    // IME composing / keyCode 229.
    expect(
      shouldIgnoreGhostKeyEvent(keyEv({ isComposing: true }), env.doc as unknown as Document),
    ).toBe(true);
    expect(shouldIgnoreGhostKeyEvent(keyEv({ keyCode: 229 }), env.doc as unknown as Document)).toBe(
      true,
    );

    // Open <dialog open> and [aria-modal="true"]:not([hidden]).
    env.setOpenModalCount(1);
    expect(shouldIgnoreGhostKeyEvent(keyEv(), env.doc as unknown as Document)).toBe(true);
    env.setOpenModalCount(0);

    env.setAriaModalOpen(true);
    expect(shouldIgnoreGhostKeyEvent(keyEv(), env.doc as unknown as Document)).toBe(true);
    env.setAriaModalOpen(false);

    // Shadow DOM editable target via composedPath()[0], plus activeElement fallback.
    const shadowInput = makeNode('input');
    expect(
      shouldIgnoreGhostKeyEvent(
        keyEv({ target: makeNode('div'), composedPath: () => [shadowInput] }),
        env.doc as unknown as Document,
      ),
    ).toBe(true);

    env.doc.activeElement = shadowInput;
    expect(shouldIgnoreGhostKeyEvent(keyEv(), env.doc as unknown as Document)).toBe(true);
    env.doc.activeElement = null;
  });

  it('cycles Shift+R cleanly, skips Shift+Alt+R & unshifted KeyR, injects body:has(.aw-ui.aw-clean) CSS, and cleans up on stop()', () => {
    const env = createFakeDomEnv();
    const { spec } = ringSpecFromName('amber-hollow', {});
    const send = vi.fn();
    const clear = vi.fn();
    const close = vi.fn();
    const setReducedMotion = vi.fn();
    const unsubSpy = vi.fn();

    let posS = 0;
    const app = {
      spec,
      readCurrentView: () => ({ pos: { ts0: 0, s: posS, u: 0, h: 35 }, look: [0, 0, 0] }),
      onRingChange: () => unsubSpy,
    } as unknown as App;

    const ctrl = attachCraftGhost(app, {
      doc: env.doc as unknown as Document,
      win: env.win as unknown as Window,
      renderSender: { send, clear, close, setReducedMotion },
    });

    const styleEl = env.styles.get('aw-craft-ghost-styles');
    expect(styleEl?.textContent).toContain('body:has(.aw-ui.aw-clean) .aw-cg-pill');
    expect(styleEl?.textContent).toContain('z-index: 15');
    expect(styleEl?.textContent).not.toContain('.aw-ui[hidden]');
    expect(ctrl.mode).toBe('champion');

    // role="status" / aria-live="polite" sits on discrete labelSpan, NOT wrapping modeBtn.
    const hostNode = env.body.children[0];
    const labelSpan = hostNode?.children[0];
    const modeBtn = hostNode?.children[1];
    expect(hostNode?.getAttribute('aria-live')).toBeNull();
    expect(labelSpan?.getAttribute('role')).toBe('status');
    expect(labelSpan?.getAttribute('aria-live')).toBe('polite');

    // Space/WASD inside pill stop propagation while Shift+R and Escape bubble.
    let stoppedCount = 0;
    for (const fn of hostNode?.listeners.get('keydown') ?? []) {
      fn({
        code: 'Space',
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        stopPropagation: () => {
          stoppedCount++;
        },
      });
      fn({
        code: 'Escape',
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        stopPropagation: () => {
          stoppedCount++;
        },
      });
      fn({
        code: 'KeyR',
        shiftKey: true,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        stopPropagation: () => {
          stoppedCount++;
        },
      });
    }
    expect(stoppedCount).toBe(1);

    // Colliding/guarded keys must NOT trigger.
    expect(env.win.dispatchKey({ shiftKey: false })).toBe(false); // KeyR (ring-picker)
    expect(env.win.dispatchKey({ shiftKey: true, altKey: true })).toBe(false); // Shift+Alt+R (crash-replay)
    expect(env.win.dispatchKey({ shiftKey: true, ctrlKey: true })).toBe(false);
    expect(env.win.dispatchKey({ repeat: true })).toBe(false);
    expect(env.win.dispatchKey({ defaultPrevented: true })).toBe(false);
    env.setUiClean(true);
    expect(env.win.dispatchKey({ shiftKey: true })).toBe(false);
    env.setUiClean(false);
    expect(ctrl.mode).toBe('champion');

    // Valid Shift+R enters record mode, records 2 frames, then modeBtn.click() cycles to pb and off.
    expect(env.win.dispatchKey({ shiftKey: true })).toBe(true);
    expect(ctrl.mode).toBe('record');
    expect(clear).toHaveBeenCalledWith(ringKey(spec));

    env.win.stepFrame(100);
    posS = 20;
    env.win.stepFrame(250);

    modeBtn?.click();
    expect(ctrl.mode).toBe('pb');

    expect(env.win.dispatchKey({ shiftKey: true })).toBe(true);
    expect(ctrl.mode).toBe('off');

    ctrl.stop();
    expect(unsubSpy).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
    expect(env.cancelledRafs.length).toBeGreaterThan(0);
    expect(env.styles.has('aw-craft-ghost-styles')).toBe(false);
    expect(hostNode?.listeners.get('keydown')?.size ?? 0).toBe(0);

    // Hotkey AND cycleMode() after stop() are no-ops.
    expect(env.win.dispatchKey({ shiftKey: true })).toBe(false);
    expect(ctrl.cycleMode()).toBe('off');
    expect(ctrl.mode).toBe('off');
  });

  it('delivers MessageChannel messages, sets active=false on clear/mismatch, and ignores malformed ports/passes', async () => {
    const { spec } = ringSpecFromName('amber-hollow', {});
    const { spec: otherSpec } = ringSpecFromName('starlit-basin', {});
    const ch = new MessageChannel();
    try {
      const listeners = new Map<string, Set<(ev: MessageEvent) => void>>();
      const scope = {
        addEventListener(type: string, fn: (ev: MessageEvent) => void) {
          let s = listeners.get(type);
          if (!s) {
            s = new Set();
            listeners.set(type, s);
          }
          s.add(fn);
        },
      };

      const states: Array<{ ghost: unknown; active: boolean; reducedMotion: boolean }> = [];
      let curActive = true;
      let curReduced = false;
      const setGhostPose = vi.fn((ghost: unknown) => {
        states.push({ ghost, active: curActive, reducedMotion: curReduced });
      });
      const setActive = vi.fn((active: boolean) => {
        curActive = active;
      });
      const setReducedMotion = vi.fn((reduced: boolean) => {
        curReduced = reduced;
      });

      const hooks = attachCraftGhostRenderBridge(
        scope as unknown as Pick<WorkerScope, 'addEventListener'>,
      );

      // Malformed non-array passes & nullish spec do not throw.
      hooks.onPasses?.(null as never, null as never);

      hooks.onPasses?.(
        [
          {
            name: 'craft-ghost',
            order: 334,
            init: async () => {},
            setRing: () => {},
            encode: () => {},
            destroy: () => {},
            setGhostPose,
            setActive,
            setReducedMotion,
          } as unknown as RenderPass,
        ],
        spec,
      );
      expect(states.at(-1)).toEqual({ ghost: null, active: false, reducedMotion: false });

      const dispatchWorkerMsg = (data: unknown) => {
        for (const fn of listeners.get('message') ?? []) {
          fn({ data } as MessageEvent);
        }
      };

      // Bind real port2, then throw malformed array & missing-addEventListener payloads at it.
      dispatchWorkerMsg({ __arcwardCraftGhostPort: true, port: ch.port2 });
      dispatchWorkerMsg([{ __arcwardCraftGhostPort: true, port: ch.port2 }]);
      dispatchWorkerMsg({ __arcwardCraftGhostPort: true, port: {} });

      const sender = createCraftGhostSender(ch.port1);
      sender.send(
        ringKey(spec),
        { pos: { ts0: 0, s: 12, u: 1, h: 42 }, mode: 'pb' },
        { active: true, reducedMotion: true },
      );

      await vi.waitFor(() => {
        expect(states.some((s) => s.ghost !== null && s.active === true)).toBe(true);
      });

      sender.clear(ringKey(spec));
      await vi.waitFor(() => {
        expect(states.at(-1)).toEqual({ ghost: null, active: false, reducedMotion: true });
      });

      // Re-send ghost on spec, then switch ring -> active=false with null ghost (never leaks active=true).
      sender.send(
        ringKey(spec),
        { pos: { ts0: 0, s: 25, u: 0, h: 50 }, mode: 'champion' },
        { active: true },
      );
      await vi.waitFor(() => {
        expect(states.at(-1)?.ghost).not.toBeNull();
      });

      hooks.onRing?.(otherSpec);
      expect(states.at(-1)).toEqual({ ghost: null, active: false, reducedMotion: true });
      sender.close();
    } finally {
      ch.port1.close();
      ch.port2.close();
    }
  });

  it('wires flag configure() MessageChannel transfer once and handles missing-DOM apply rejection cleanly', async () => {
    expect(flag.name).toBe(CRAFT_GHOST_FLAG);
    const posted: unknown[] = [];
    const opts = {
      workers: (_kind: string, _index: number) => ({
        postMessage(msg: unknown) {
          posted.push(msg);
        },
        terminate() {},
        addEventListener() {},
        removeEventListener() {},
      }),
    };
    const cleanupCfg = flag.configure?.(opts as never);
    const w = opts.workers('render', 0);
    w.postMessage({ noop: true });
    expect(posted.length).toBe(2);
    expect((posted[0] as { __arcwardCraftGhostPort?: boolean }).__arcwardCraftGhostPort).toBe(true);

    // apply() in Node (no globalThis.document) hits .catch() cleanly and closes port without unhandledRejection.
    const stopFlag = flag.apply?.({} as App);
    await import('./boot.ts');
    for (let i = 0; i < 6; i++) await Promise.resolve();
    stopFlag?.();
    cleanupCfg?.();
  });
});
