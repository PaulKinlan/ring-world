import { FLIGHT_OVERDRIVE_EVENT, FLIGHT_OVERDRIVE_READY_EVENT } from '@arcward/ui';
import { describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import { attachBoostOverdrive, resolveBoostOverdriveHotkey } from './boot.ts';

function makeKey(overrides: Record<string, unknown> = {}) {
  return {
    code: 'KeyQ',
    defaultPrevented: false,
    repeat: false,
    isComposing: false,
    keyCode: 81,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    target: null,
    ...overrides,
  };
}

describe('boost-overdrive hotkey guards & controller lifecycle', () => {
  it('classifies Q/E/R/B and enforces IME, modal, editable, and Clean View guards', () => {
    const cleanDoc = {
      activeElement: null,
      documentElement: { classList: { contains: () => false } },
      body: { classList: { contains: () => false } },
      querySelector: () => null,
    };

    expect(resolveBoostOverdriveHotkey(makeKey({ code: 'KeyQ' }), cleanDoc)).toBe('roll-left');
    expect(resolveBoostOverdriveHotkey(makeKey({ code: 'KeyE' }), cleanDoc)).toBe('roll-right');
    expect(resolveBoostOverdriveHotkey(makeKey({ code: 'KeyR' }), cleanDoc)).toBe('split-s');
    expect(resolveBoostOverdriveHotkey(makeKey({ code: 'KeyB' }), cleanDoc)).toBe('boost-pulse');
    expect(resolveBoostOverdriveHotkey(makeKey({ code: 'KeyW' }), cleanDoc)).toBeNull();

    expect(resolveBoostOverdriveHotkey(null, cleanDoc)).toBeNull();
    expect(resolveBoostOverdriveHotkey(makeKey({ isComposing: true }), cleanDoc)).toBeNull();
    expect(resolveBoostOverdriveHotkey(makeKey({ keyCode: 229 }), cleanDoc)).toBeNull();
    expect(resolveBoostOverdriveHotkey(makeKey({ shiftKey: true }), cleanDoc)).toBeNull();
    expect(
      resolveBoostOverdriveHotkey(makeKey(), {
        ...cleanDoc,
        documentElement: { classList: { contains: (c: string) => c === 'aw-clean' } },
      }),
    ).toBeNull();
    expect(
      resolveBoostOverdriveHotkey(makeKey(), {
        ...cleanDoc,
        querySelector: (s: string) => (s.includes('dialog[open]') ? ({} as Element) : null),
      }),
    ).toBeNull();
  });

  it('isolates nullish opts, throwing app/host hooks, and cleans up safely on stop()', () => {
    const docListeners = new Map<string, Set<EventListener>>();
    const winListeners = new Map<string, Set<EventListener>>();
    const dispatched: Array<{ type: string; detail: unknown }> = [];

    const doc = {
      documentElement: { classList: { contains: () => false } },
      body: { classList: { contains: () => false } },
      querySelector: () => null,
      addEventListener(type: string, fn: EventListener) {
        let set = docListeners.get(type);
        if (!set) {
          set = new Set();
          docListeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener(type: string, fn: EventListener) {
        docListeners.get(type)?.delete(fn);
      },
      dispatchEvent(ev: Event) {
        const ce = ev as CustomEvent;
        dispatched.push({ type: ev.type, detail: ce.detail });
        return true;
      },
    };
    const win = {
      matchMedia: () => {
        throw new Error('matchMedia unavailable');
      },
      addEventListener(type: string, fn: EventListener) {
        let set = winListeners.get(type);
        if (!set) {
          set = new Set();
          winListeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener(type: string, fn: EventListener) {
        winListeners.get(type)?.delete(fn);
      },
    };

    const app = {
      readCurrentView: () => {
        throw new Error('view unavailable');
      },
      onRingChange: () => {
        return () => {
          throw new Error('ring unsub error');
        };
      },
    } as unknown as App;

    const ctrl = attachBoostOverdrive(app, {
      doc: doc as unknown as Document,
      win: win as unknown as Window,
    });
    expect(ctrl.latestHudDetail.active).toBe(false);
    expect(docListeners.get(FLIGHT_OVERDRIVE_READY_EVENT)?.size).toBe(1);
    expect(winListeners.get('keydown')?.size).toBe(1);

    // Calling triggers while unmounted stays dormant without throwing.
    ctrl.triggerPulse();
    ctrl.triggerBarrelRoll(-1);
    ctrl.triggerSplitS();
    ctrl.refreshNow();
    expect(ctrl.latestHudDetail.active).toBe(false);

    // Stop isolates throwing unsubRing and removes all listeners cleanly.
    expect(() => ctrl.stop()).not.toThrow();
    expect(docListeners.get(FLIGHT_OVERDRIVE_READY_EVENT)?.size).toBe(0);
    expect(winListeners.get('keydown')?.size).toBe(0);
    expect(dispatched.some((e) => e.type === FLIGHT_OVERDRIVE_EVENT)).toBe(true);

    // Array/null opts never throw.
    const ctrl2 = attachBoostOverdrive({} as unknown as App, [] as unknown as never);
    expect(ctrl2.latestHudDetail.visible).toBe(false);
    expect(() => ctrl2.stop()).not.toThrow();
    vi.restoreAllMocks();
  });
});
